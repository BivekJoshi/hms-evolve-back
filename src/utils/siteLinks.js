import { ApiError } from './ApiError.js';
import { EMAIL_PATTERN, readText } from './readBody.js';
import { toPlainDigits } from './search.js';

/**
 * Links on a hospital's web page, as `{ label, to }`. `to` is one of: a part of the
 * front page ("#doctors"), the list of news ("news"), a page the hospital wrote
 * ("page:12", so that the link holds when its address changes), or an address elsewhere,
 * a number to call, an email address. Nothing else: a link must never run anything.
 */

const PARTS = ['#doctors', '#about', '#steps', '#testimonials', '#questions', '#contact'];
const MAX_MENU = 8;

const isWebAddress = (text) => URL.canParse(text) && ['http:', 'https:'].includes(new URL(text).protocol);

/** A number without what people put between its digits. */
const bareNumber = (text) => toPlainDigits(text).replace(/[\s().-]/g, '');

/** Where a link leads, as it is kept, or null when no link can lead there. */
function readTarget(to) {
  if (to === 'news' || PARTS.includes(to) || /^page:[1-9]\d{0,8}$/.test(to)) return to;
  if (to.startsWith('tel:')) {
    const number = bareNumber(to.slice(4));
    return /^\+?\d{3,15}$/.test(number) ? `tel:${number}` : null;
  }
  if (to.startsWith('mailto:')) return EMAIL_PATTERN.test(to.slice(7)) ? to : null;
  return isWebAddress(to) ? to : null;
}

/** One link. A part left blank stays blank: it is a draft until it is published. */
export function readLink(raw) {
  const link = { label: readText(raw ?? {}, 'label', 'The words of a link', { maxLength: 60 }), to: readText(raw ?? {}, 'to', 'Where a link leads', { maxLength: 500 }) };
  const to = link.to && readTarget(link.to);
  if (link.to && !to) {
    if (link.to.startsWith('tel:')) throw ApiError.badRequest(`Write the phone number of “${link.label ?? 'the link'}” in digits, such as 071540000`);
    throw ApiError.badRequest(`“${link.to}” is no address a link can lead to. A web address starts with https://`);
  }
  return link.label || to ? { ...link, to } : null;
}

/** The links at the top or at the foot, or null for those of the page itself. */
export function readMenu(raw) {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length > MAX_MENU) throw ApiError.badRequest(`A menu has at most ${MAX_MENU} links`);
  return raw.map((entry) => {
    const link = readLink(entry);
    if (!link?.label || !link.to) throw ApiError.badRequest('Give every link in the menu its words and where it leads');
    return link;
  });
}

/**
 * The link as a visitor gets it, `{ label, href }`, or null when it leads nowhere:
 * half filled in, or to a page that isn't published. `addresses` are those of the
 * published pages by their ids.
 */
export function openLink(link, addresses) {
  if (!link?.label || !link.to) return null;
  const { label, to } = link;
  if (to === 'news') return { label, href: '/news' };
  if (to.startsWith('#')) return { label, href: `/${to}` };
  if (!to.startsWith('page:')) return { label, href: to };
  const slug = addresses.get(Number(to.slice(5)));
  return slug ? { label, href: slug === 'home' ? '/' : `/page/${slug}` } : null;
}

const NETWORKS = {
  facebook: ['facebook.com', 'fb.com'],
  instagram: ['instagram.com'],
  youtube: ['youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'],
  linkedin: ['linkedin.com'],
  x: ['x.com', 'twitter.com'],
};
const NAMES = { facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', tiktok: 'TikTok', linkedin: 'LinkedIn', x: 'X' };

/** The hospital's pages elsewhere, each really at that network, and its WhatsApp number. */
export function readSocialLinks(raw) {
  const body = raw ?? {};
  const links = {};
  for (const [name, hosts] of Object.entries(NETWORKS)) {
    const typed = readText(body, name, NAMES[name], { maxLength: 300 });
    if (!typed) continue;
    const address = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    const host = isWebAddress(address) ? new URL(address).hostname : '';
    if (!hosts.some((own) => host === own || host.endsWith(`.${own}`))) throw ApiError.badRequest(`This is not an address at ${NAMES[name]}: ${typed}`);
    links[name] = address.replace(/^http:/i, 'https:');
  }
  const whatsapp = readText(body, 'whatsapp', 'WhatsApp', { maxLength: 30 });
  if (whatsapp) {
    const typed = bareNumber(whatsapp).replace(/^00/, '+');
    // A mobile number of Nepal as people write it here. Any other needs its country code.
    const number = /^9[678]\d{8}$/.test(typed) ? `+977${typed}` : typed.replace(/^(?=\d{11})/, '+');
    if (!/^\+\d{8,15}$/.test(number)) throw ApiError.badRequest('Write the WhatsApp number with its country code, for example +977 9800000000');
    links.whatsapp = number;
  }
  return links;
}
