import { ApiError } from './ApiError.js';
import { isId, readText } from './readBody.js';
import { openLink, readLink } from './siteLinks.js';

/**
 * The sections a hospital's page is put together from. Each is
 * `{ type, title, ground, … }` with the fields named in SECTIONS; everything written in
 * them is plain text. The editor and the page itself are the frontend's
 * (constants/siteSections.js and components/site/sections there).
 */

const MAX_SECTIONS = 30;

/** What stands behind the section: the page's own ground, a tint, or the hospital's colour. */
const GROUNDS = ['PLAIN', 'TINT', 'COLOR'];

// How each field is read. A draft may have gaps; publishing looks for them (gapsIn).
const words = (maxLength) => (raw, name) => readText({ [name]: raw }, name, 'This text', { maxLength });
const id = (raw) => (isId(raw) ? raw : null);
const side = (raw) => (raw === 'RIGHT' ? 'RIGHT' : 'LEFT');
const link = (raw) => readLink(raw);
const list = (most, fields) => (raw) => {
  const items = Array.isArray(raw) ? raw : [];
  if (items.length > most) throw ApiError.badRequest(`There is room for ${most} in this section`);
  return items.map((item) => readFields(fields, item));
};

const readFields = (fields, raw) => Object.fromEntries(Object.entries(fields).map(([name, read]) => [name, read(raw?.[name], name)]));

/** `needs`: what must be filled in before it is published, in the section or in each of its items. */
const SECTIONS = {
  TEXT: { label: 'Text', fields: { text: words(8000) }, needs: ['text'] },
  FEATURE: { label: 'Picture and text', fields: { text: words(3000), pictureId: id, side, link }, needs: ['text', 'pictureId'] },
  CARDS: { label: 'Cards', fields: { items: list(12, { title: words(80), text: words(400), pictureId: id, link }) }, needsItems: ['title'] },
  FIGURES: { label: 'Figures', fields: { items: list(6, { value: words(24), label: words(80) }) }, needsItems: ['value', 'label'] },
  STEPS: { label: 'Steps', fields: { items: list(8, { title: words(80), text: words(400) }) }, needsItems: ['title'] },
  GALLERY: { label: 'Pictures', fields: { items: list(24, { pictureId: id, caption: words(200) }) }, needsItems: ['pictureId'] },
  LOGOS: { label: 'Logos', fields: { items: list(16, { pictureId: id, caption: words(80) }) }, needsItems: ['pictureId'] },
  QUESTIONS: { label: 'Questions', fields: { items: list(20, { question: words(255), answer: words(3000) }) }, needsItems: ['question', 'answer'] },
  FILES: { label: 'Files to download', fields: { items: list(12, { fileId: id, label: words(120) }) }, needsItems: ['fileId'] },
  CALL: { label: 'Sentence and button', fields: { text: words(200), link }, needs: ['text', 'link'] },
  // Filled in by themselves
  DOCTORS: { label: 'Doctors', fields: { departmentId: id } },
  NEWS: { label: 'News', fields: {} },
  TESTIMONIALS: { label: 'Testimonials', fields: {} },
  CONTACT: { label: 'How to reach you', fields: {} },
};

/** A page's sections as they are stored: only known ones, only their own fields. */
export function readSections(raw) {
  if (!Array.isArray(raw)) throw ApiError.badRequest('A page is a list of sections');
  if (raw.length > MAX_SECTIONS) throw ApiError.badRequest(`A page has at most ${MAX_SECTIONS} sections`);
  return raw.map((section) => {
    const shape = Object.hasOwn(SECTIONS, section?.type) ? SECTIONS[section.type] : null;
    if (!shape) throw ApiError.badRequest('There is no such kind of section');
    return {
      type: section.type,
      title: readText(section, 'title', 'The title of a section', { maxLength: 150 }),
      ground: GROUNDS.includes(section.ground) ? section.ground : 'PLAIN',
      ...readFields(shape.fields, section),
    };
  });
}

/** A ready-made page marks what only the hospital knows: "⟦your visiting hours⟧". */
const MARK = /⟦([^⟦⟧]{1,80})⟧/g;
const marksIn = (value) => [...new Set([...JSON.stringify(value).matchAll(MARK)].map((match) => match[1].trim()))];

const isBlank = (value, name) => (name === 'link' ? !value?.label || !value.to : value === null);

/** Why a page can't be published yet, in sentences. `fileIds`: the pictures and files there are. */
export function gapsIn({ title, summary, sections }, fileIds) {
  const gaps = marksIn([title, summary, sections]).map((mark) => `Write your own in place of “${mark.replace(/\.$/, '')}”.`);
  if (!sections.length) gaps.push('The page has no sections yet.');
  sections.forEach((section, index) => {
    const { label, needs = [], needsItems } = SECTIONS[section.type];
    const name = `Section ${index + 1}, “${section.title ?? label}”`;
    const items = section.items ?? [];
    if (needsItems && !items.length) gaps.push(`${name}, is empty.`);
    else if (needs.some((field) => isBlank(section[field], field)) || items.some((item) => needsItems.some((field) => isBlank(item[field], field)))) gaps.push(`${name}, is not filled in completely.`);
    else if (filesOf([section]).some((fileId) => !fileIds.has(fileId))) gaps.push(`${name}, has a picture or file that was deleted.`);
  });
  return gaps;
}

const TEXT_LINK = /\[([^\][\n]+)\]\(([^)\n]*)\)/g;
// What the page itself takes for a link: helper/richText.js in the frontend.
const isTextLink = (address) => /^(https?:\/\/|mailto:|www\.|\/(?!\/))\S+$/.test(address) || /^tel:[+\d०-९\s.-]+$/.test(address);

/** What visitors won't find on it, though it can be published: buttons to pages they can't open, and links that don't work. `pages`: `[{ id, title, isPublished }]`. */
export function hintsIn({ sections }, pages) {
  const hints = sections.flatMap((section, index) => {
    const name = `Section ${index + 1}, “${section.title ?? SECTIONS[section.type].label}”`;
    const parts = [section, ...(section.items ?? [])];
    const buttons = parts.flatMap(({ link }) => {
      if (!link?.label || !link.to?.startsWith('page:')) return [];
      const page = pages.find(({ id }) => id === Number(link.to.slice(5)));
      if (page?.isPublished) return [];
      return [`${name}: visitors don't see “${link.label}”, because ${page ? `the page “${page.title}” isn't published` : 'the page it leads to was deleted'}.`];
    });
    const words = parts.flatMap(({ text, answer }) => [text, answer]).filter(Boolean).join('\n');
    const broken = [...words.matchAll(TEXT_LINK)].filter(([, , address]) => !isTextLink(address)).map(([, label]) => `${name}: the link “${label}” doesn't work. Write its whole address.`);
    return [...buttons, ...broken];
  });
  return [...new Set(hints)];
}

/** The pictures and files these sections show, by their ids. */
export function filesOf(sections) {
  return sections.flatMap(({ pictureId, items = [] }) => [pictureId, ...items.flatMap((item) => [item.pictureId, item.fileId])]).filter(Boolean);
}

/**
 * Sections as a visitor gets them: pictures with their addresses, links that lead
 * somewhere, and the parts that fill themselves in. `has` is what the hospital has:
 * `{ files, addresses, doctors, news, testimonials }`.
 */
export function openSections(sections, { files, addresses, doctors, news, testimonials }) {
  const open = ({ pictureId, fileId, link: raw, ...rest }) => ({
    ...rest,
    ...(pictureId !== undefined && { picture: files.get(pictureId) ?? null }),
    ...(fileId !== undefined && { file: files.get(fileId) ?? null }),
    ...(raw !== undefined && { link: openLink(raw, addresses) }),
  });
  const FILLED = {
    DOCTORS: ({ departmentId, ...section }) => ({ ...section, doctors: doctors(departmentId) }),
    NEWS: (section) => ({ ...section, posts: news }),
    TESTIMONIALS: (section) => ({ ...section, testimonials }),
  };
  return sections.map((section) => {
    const shown = FILLED[section.type]?.(section) ?? open(section);
    if (!shown.items) return shown;
    const items = shown.items.map(open);
    const showsFiles = ['GALLERY', 'LOGOS', 'FILES'].includes(section.type);
    return { ...shown, items: showsFiles ? items.filter((item) => item.picture ?? item.file) : items };
  });
}

/** Words for an address: "Free eye camp!" is "free-eye-camp". Empty when nothing of it can be written there. */
export const toSlug = (text) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-').slice(0, 70).replace(/-$/, '');

/** A free address for something with this title: `isTaken(slug)` asks the database. */
export async function findSlug(title, fallback, isTaken) {
  const base = toSlug(title) || fallback;
  for (let number = 1; ; number += 1) {
    const slug = number === 1 ? base : `${base}-${number}`;
    if (!(await isTaken(slug))) return slug;
  }
}
