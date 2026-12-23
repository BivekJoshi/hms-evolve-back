import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { toSlug } from '../src/utils/siteSections.js';
import { browser, newDoctor, newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n%%EOF');
const upload = (bytes, fields) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  body.append('file', new Blob([bytes]), 'x');
  return body;
};

/** A web page, and what its admin and its visitors ask for. */
async function newSite(values = {}) {
  const hospital = await newHospital();
  const at = (path = '') => `/hospital/website${path}`;
  const { website } = await hospital.admin.get(at());
  await hospital.admin.put(at(), { ...website, headline: 'Care in Butwal', ...values });
  const visitor = browser();
  const ask = (method) => async (path, body) => hospital.admin[method](at(path), body);
  return {
    ...hospital,
    website,
    slug: website.slug,
    get: ask('get'), post: ask('post'), put: ask('put'), patch: ask('patch'), remove: ask('delete'),
    visit: (path = '') => visitor.get(`/sites/${website.slug}${path}`),
    write: (body) => visitor.post(`/sites/${website.slug}/messages`, body),
  };
}

/** A page with these sections, as a draft. Without when it was read, so that a test can save it as often as it likes. */
async function newPage(site, title, sections, values = {}) {
  const { page } = await site.post('/pages', { title });
  const saved = (await site.put(`/pages/${page.id}`, { ...page, sections, ...values })).page;
  return { ...saved, updatedAt: undefined };
}
const TEXT = { type: 'TEXT', title: 'Who we are', text: 'Two wards and a pharmacy.' };

test('the look: one of our designs, two colours, and light or dark', async () => {
  const site = await newSite();
  const ours = { design: 'BOARD', color: '#0B5D4B', accent: '#D9930D', themeMode: 'LIGHT' };
  assert.deepEqual((await site.visit()).site.look, ours);
  const look = { design: 'GARDEN', color: '#1f5fa8', accent: '#e07a3f', themeMode: 'SYSTEM' };
  for (const wrong of [{ design: 'CASTLE' }, { color: 'red' }, { color: '#12345' }, { accent: '#fff;}body{display:none' }, { accent: undefined }, { themeMode: 'DIM' }]) {
    assert.equal((await site.put('/look', { ...look, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  const saved = await site.put('/look', look);
  assert.equal(saved.status, 200);
  const shown = { ...look, color: '#1F5FA8', accent: '#E07A3F' };
  assert.deepEqual((await site.visit()).site.look, shown);
  assert.equal(saved.website.headline, 'Care in Butwal', 'the words stay');

  // Staff work in it, and sign in with it also while the page is offline
  const { me } = await newStaff(site.admin, 'NURSE');
  const { design, ...colors } = shown;
  assert.deepEqual((await me.get('/auth/check-auth')).hospital.website, colors);
  await site.patch('', { isPublished: false });
  const before = (await site.visit()).site;
  assert.deepEqual([before.look.design, before.page], [design, null]);
});

test('a page is a draft until it is published, and changes to it wait too', async () => {
  const site = await newSite();
  const page = await newPage(site, 'About us!', [TEXT], { summary: 'Since 2040' });
  assert.deepEqual([page.slug, page.isPublished, page.gaps], ['about-us', false, []]);
  assert.equal((await site.visit('/pages/about-us')).status, 404);
  assert.equal((await site.get('/preview/pages/about-us')).page.summary, 'Since 2040');
  assert.deepEqual((await site.visit()).site.page.pages, []);

  await site.post(`/pages/${page.id}/publish`);
  const shown = await site.visit('/pages/about-us');
  assert.deepEqual(shown.page, { title: 'About us!', summary: 'Since 2040', sections: [{ type: 'TEXT', title: 'Who we are', ground: 'PLAIN', text: 'Two wards and a pharmacy.' }] });
  assert.deepEqual((await site.visit()).site.page.pages, [{ slug: 'about-us', title: 'About us!' }]);

  const changed = (await site.put(`/pages/${page.id}`, { ...page, title: 'New name', sections: [{ ...TEXT, text: 'Three wards.' }] })).page;
  assert.deepEqual([changed.isPublished, changed.hasChanges], [true, true]);
  assert.equal((await site.visit('/pages/about-us')).page.sections[0].text, 'Two wards and a pharmacy.');
  assert.equal((await site.visit()).site.page.pages[0].title, 'About us!');
  const published = (await site.post(`/pages/${page.id}/publish`)).page;
  assert.equal(published.hasChanges, false);
  assert.equal((await site.visit('/pages/about-us')).page.title, 'New name');

  // Back to the first version, as a draft
  assert.equal(published.versions.length, 2);
  const restored = (await site.post(`/pages/${page.id}/restore`, { versionId: published.versions[1].id })).page;
  assert.deepEqual([restored.title, restored.hasChanges], ['About us!', true]);
  assert.equal((await site.visit('/pages/about-us')).page.title, 'New name');

  assert.equal((await site.remove(`/pages/${page.id}`)).code, 'PAGE_PUBLISHED');
  await site.post(`/pages/${page.id}/unpublish`);
  assert.equal((await site.visit('/pages/about-us')).status, 404);
  assert.equal((await site.remove(`/pages/${page.id}`)).status, 200);
  assert.equal((await site.get(`/pages/${page.id}`)).status, 404);
  assert.equal(await prisma.sitePageVersion.count({ where: { pageId: page.id } }), 0);
});

test('the last 20 versions of a page are kept', async () => {
  const site = await newSite();
  const page = await newPage(site, 'Often', [TEXT]);
  for (let count = 0; count < 22; count += 1) await site.post(`/pages/${page.id}/publish`);
  assert.equal((await site.get(`/pages/${page.id}`)).page.versions.length, 20);
});

test('pages have addresses of their own', async () => {
  assert.equal(toSlug('Free eye camp — Saturday!'), 'free-eye-camp-saturday');
  assert.equal(toSlug('Über uns'), 'uber-uns');
  assert.equal(toSlug('आँखा शिविर'), '');
  const site = await newSite();
  const titles = ['Contact', 'Contact', 'home', 'सम्पर्क'];
  const pages = [];
  for (const title of titles) pages.push((await site.post('/pages', { title })).page);
  assert.deepEqual(pages.map((page) => page.slug), ['contact', 'contact-2', 'home-2', 'page']);
  const move = (slug) => site.put(`/pages/${pages[1].id}`, { ...pages[1], slug });
  for (const taken of ['contact', 'home']) assert.equal((await move(taken)).code, 'ADDRESS_TAKEN');
  for (const wrong of ['', 'two words', '../x', 'a--b', 'é']) assert.equal((await move(wrong)).status, 400, wrong);
  assert.equal((await move('Find-Us')).page.slug, 'find-us');
});

test('only sections we know are kept, and only what belongs to them', async () => {
  const site = await newSite();
  const { page } = await site.post('/pages', { title: 'Mixed' });
  const save = (sections) => site.put(`/pages/${page.id}`, { ...page, sections });
  for (const wrong of ['x', null, [{ type: 'SCRIPT' }], [{ type: 'constructor' }], [null], Array(31).fill(TEXT), [{ type: 'TEXT', text: 5 }], [{ type: 'CARDS', items: Array(13).fill({}) }]]) {
    assert.equal((await save(wrong)).status, 400, JSON.stringify(wrong)?.slice(0, 60));
  }
  const { page: saved } = await save([{ ...TEXT, ground: 'LAVA', onClick: 'alert(1)' }, { type: 'CARDS', items: [{ title: 'Eye', html: '<b>' }, 'x'] }]);
  assert.deepEqual(saved.sections, [
    { type: 'TEXT', title: 'Who we are', ground: 'PLAIN', text: 'Two wards and a pharmacy.' },
    { type: 'CARDS', title: null, ground: 'PLAIN', items: [{ title: 'Eye', text: null, pictureId: null, link: null }, { title: null, text: null, pictureId: null, link: null }] },
  ]);
});

test('what is missing stops a page from being published', async () => {
  const site = await newSite();
  const publish = async (sections) => {
    const page = await newPage(site, 'Gaps', sections);
    const answer = await site.post(`/pages/${page.id}/publish`);
    assert.equal(page.gaps.length > 0, answer.status === 400);
    return answer;
  };
  assert.match((await publish([])).message, /no sections/);
  assert.match((await publish([{ type: 'TEXT', text: 'Open since ⟦year⟧.' }])).message, /⟦|“year”/);
  assert.match((await publish([TEXT, { type: 'FIGURES', items: [{ value: '4' }] }])).message, /Section 2, “Figures”/);
  assert.match((await publish([{ type: 'CALL', text: 'Come', link: { label: 'Here' } }])).message, /not filled in/);
  assert.match((await publish([{ type: 'GALLERY', items: [{ pictureId: 999999 }] }])).message, /deleted/);
  assert.equal((await publish([TEXT, { type: 'CONTACT' }])).status, 200);
});

test('links lead to our own parts and pages or to a real address, never to a script', async () => {
  const site = await newSite();
  const target = await newPage(site, 'Visiting hours', [TEXT]);
  const link = (to) => ({ type: 'CALL', text: 'Come and see us', link: { label: 'Go', to } });
  const page = await newPage(site, 'Links', [link('#contact')]);
  const save = (to) => site.put(`/pages/${page.id}`, { ...page, sections: [link(to)] });
  for (const wrong of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '//evil.com', 'evil.com', '#else', 'page:x', 'page:0', 'mailto:x', 'tel:abc', 'file:///etc/passwd']) {
    assert.equal((await save(wrong)).status, 400, wrong);
  }
  const shown = async (to) => {
    assert.equal((await save(to)).status, 200, to);
    await site.post(`/pages/${page.id}/publish`);
    return (await site.visit('/pages/links')).page.sections[0].link;
  };
  assert.deepEqual(await shown('#doctors'), { label: 'Go', href: '/#doctors' });
  assert.deepEqual(await shown('news'), { label: 'Go', href: '/news' });
  assert.deepEqual(await shown('tel:+977 71-540000'), { label: 'Go', href: 'tel:+97771540000' });
  assert.deepEqual(await shown('tel:९८४१ ००००००'), { label: 'Go', href: 'tel:9841000000' });
  assert.deepEqual(await shown('https://example.com/x?y=1'), { label: 'Go', href: 'https://example.com/x?y=1' });
  assert.equal(await shown(`page:${target.id}`), null, 'to a page nobody can see yet');
  await site.post(`/pages/${target.id}/publish`);
  assert.deepEqual(await shown(`page:${target.id}`), { label: 'Go', href: '/page/visiting-hours' });
  // It holds when the page moves
  await site.put(`/pages/${target.id}`, { ...target, slug: 'visits' });
  assert.equal((await site.visit('/pages/links')).page.sections[0].link.href, '/page/visits');
});

test('menus and the hospital’s pages elsewhere', async () => {
  const site = await newSite();
  const hidden = await newPage(site, 'Hidden', [TEXT]);
  const links = {
    headerMenu: [{ label: 'Doctors', to: '#doctors' }, { label: 'Not yet', to: `page:${hidden.id}` }],
    footerMenu: ['#doctors', '#about', '#steps', '#testimonials', '#questions', '#contact', 'news'].map((to) => ({ label: to, to })), // all that the page's own menu leads to
    socialLinks: { facebook: 'www.facebook.com/star', whatsapp: '+977 980-0000000', myspace: 'x' },
  };
  assert.deepEqual((await site.visit()).site.page.menus, { header: null, footer: null });
  assert.equal((await site.put('/links', links)).status, 200);
  const { menus, socialLinks } = (await site.visit()).site.page;
  assert.deepEqual(menus.header, [{ label: 'Doctors', href: '/#doctors' }]);
  assert.deepEqual(menus.footer.map((link) => link.href), ['/#doctors', '/#about', '/#steps', '/#testimonials', '/#questions', '/#contact', '/news']);
  assert.deepEqual(socialLinks, { facebook: 'https://www.facebook.com/star', whatsapp: '+9779800000000' });
  for (const wrong of [
    { headerMenu: 'x' }, { headerMenu: Array(9).fill({ label: 'a', to: 'news' }) }, { headerMenu: [{ label: 'a' }] }, { footerMenu: [{ label: 'a', to: 'javascript:1' }] },
    { socialLinks: { facebook: 'https://facebook.com.evil.com/x' } }, { socialLinks: { youtube: 'https://facebook.com/x' } }, { socialLinks: { whatsapp: '98' } },
  ]) assert.equal((await site.put('/links', { ...links, ...wrong })).status, 400, JSON.stringify(wrong));
  await site.put('/links', { ...links, headerMenu: null });
  assert.equal((await site.visit()).site.page.menus.header, null, 'back to the one the page makes');

  const kept = async (social) => (await site.put('/links', { ...links, socialLinks: social })).website?.socialLinks;
  for (const typed of ['9800000000', '00977 9800000000', '९८००००००००', '9779800000000']) assert.deepEqual(await kept({ whatsapp: typed }), { whatsapp: '+9779800000000' }, typed);
  assert.deepEqual(await kept({ whatsapp: '+45 12 34 56 78' }), { whatsapp: '+4512345678' });
  for (const unclear of ['071540000', '01-4412345', '98000000001']) assert.equal((await site.put('/links', { ...links, socialLinks: { whatsapp: unclear } })).status, unclear === '98000000001' ? 200 : 400, unclear);
  assert.deepEqual(await kept({ linkedin: 'np.linkedin.com/company/star' }), { linkedin: 'https://np.linkedin.com/company/star' });
  assert.equal(await kept({ linkedin: 'https://evil-linkedin.com/star' }), undefined);
});

test('two people at work on one page: the second hears of the first', async () => {
  const site = await newSite();
  const { page } = await site.get(`/pages/${(await newPage(site, 'Wards', [TEXT])).id}`);
  const { page: first } = await site.put(`/pages/${page.id}`, { ...page, title: 'Our wards' });
  assert.equal(first.title, 'Our wards');
  const second = await site.put(`/pages/${page.id}`, { ...page, title: 'All wards' });
  assert.deepEqual([second.status, second.code], [409, 'CHANGED']);
  assert.equal((await site.get(`/pages/${page.id}`)).page.title, 'Our wards');
  assert.equal((await site.put(`/pages/${page.id}`, { ...page, title: 'All wards', anyway: ['CHANGED'] })).page.title, 'All wards');
  assert.equal((await site.put(`/pages/${page.id}`, { ...first, title: 'Late', updatedAt: undefined })).status, 200, 'a program that doesn’t say when it read it');

  const { post } = await site.post('/posts', { kind: 'NEWS', title: 'Camp', body: 'On Saturday', show: 'NO' });
  const save = (values) => site.put(`/posts/${post.id}`, { ...post, show: 'NO', ...values });
  assert.equal((await save({ body: 'On Sunday' })).status, 200);
  assert.equal((await save({ body: 'On Monday' })).code, 'CHANGED');
  assert.equal((await save({ body: 'On Monday', anyway: ['CHANGED'] })).post.body, 'On Monday');
});

test('what visitors won’t find on a page is said, and doesn’t stop it', async () => {
  const site = await newSite();
  const draft = await newPage(site, 'Packages', [TEXT]);
  const gone = await newPage(site, 'Old', [TEXT]);
  const button = (label, to) => ({ type: 'CALL', text: 'Come', link: { label, to } });
  const words = 'Take [the form](www.star.test/form), [call](tel:071 540000) or [write](mailto:a@b.test). [Broken](form.pdf) and [half](https://).';
  const page = await newPage(site, 'Links', [button('See them', `page:${draft.id}`), button('See it', `page:${gone.id}`), button('News', 'news'), { ...TEXT, text: words }]);
  await site.remove(`/pages/${gone.id}`);
  const { hints, gaps } = (await site.get(`/pages/${page.id}`)).page;
  assert.deepEqual(gaps, []);
  assert.deepEqual(hints.map((hint) => hint.match(/^Section (\d)/)[1]), ['1', '2', '4', '4']);
  assert.match(hints[0], /“Packages” isn't published/);
  assert.match(hints[1], /deleted/);
  assert.deepEqual([hints[2].includes('“Broken”'), hints[3].includes('“half”')], [true, true]);
  assert.equal((await site.post(`/pages/${page.id}/publish`)).status, 200);
  await site.post(`/pages/${draft.id}/publish`);
  assert.equal((await site.get(`/pages/${page.id}`)).page.hints.length, 3);
});

test('ready-made pages come as drafts that still need the hospital’s own words', async () => {
  const site = await newSite();
  const { starters } = await site.get('/pages');
  assert.deepEqual(starters.map((starter) => starter.key), ['about', 'services', 'visitors', 'privacy']);
  const added = await site.post('/pages/starters', { keys: ['home', 'about'] });
  assert.deepEqual(added.pages.map((page) => [page.slug, page.isPublished]), [['home', true], ['about', false]], '"home" was there before');
  assert.deepEqual(added.starters.map((starter) => starter.key), ['services', 'visitors', 'privacy']);
  assert.equal((await site.post('/pages/starters', { keys: ['about', 'services'] })).pages.length, 3, 'none twice');
  for (const keys of [[], ['castle'], ['constructor'], 'about']) assert.equal((await site.post('/pages/starters', { keys })).status, 400);

  const about = added.pages.find((page) => page.slug === 'about');
  assert.equal((await site.post(`/pages/${about.id}/publish`)).code, 'PAGE_HAS_GAPS');
  assert.match((await site.get(`/pages/${about.id}`)).page.sections[0].text, /^Hospital \d+ has been caring/);

});

test('the front page starts with ready-made sections, which the hospital can change and take off', async () => {
  const site = await newSite();
  const [{ id, hasChanges }] = (await site.get('/pages')).pages;
  const { page: home } = await site.get(`/pages/${id}`);
  assert.deepEqual([home.isHome, home.isPublished, hasChanges, home.gaps, home.versions.length], [true, true, false, [], 1]);
  const shown = async (from = site.visit) => (await from()).site.page.sections.map((section) => section.title);
  assert.deepEqual(await shown(), ['What to bring', 'How a visit works']);

  // It has no address of its own
  assert.equal((await site.visit('/pages/home')).status, 404);
  assert.deepEqual((await site.visit()).site.page.pages, []);

  await site.put(`/pages/${id}`, { ...home, sections: [TEXT] });
  assert.deepEqual([await shown(), await shown(() => site.get('/preview'))], [['What to bring', 'How a visit works'], ['Who we are']]);
  await site.post(`/pages/${id}/publish`);
  assert.deepEqual(await shown(), ['Who we are']);
  await site.post(`/pages/${id}/unpublish`);
  assert.deepEqual(await shown(), []);

  // Deleted, it can be had again, as a draft like any other
  await site.remove(`/pages/${id}`);
  const { pages } = await site.post('/pages/starters', { keys: ['home'] });
  assert.deepEqual(pages.map((page) => [page.slug, page.isPublished]), [['home', false]]);
  assert.deepEqual(await shown(), []);
});

test('sections that fill themselves in show only what is public', async () => {
  const site = await newSite({ showDoctors: false });
  const { department } = await site.admin.post('/hospital/departments', { name: 'Eye' });
  const eye = await newDoctor(site.admin, { name: 'Dr Eye', consultationFee: 734 });
  await site.admin.put(`/hospital/doctors/${eye.id}`, { departmentId: department.id });
  await newDoctor(site.admin, { name: 'Dr Skin' });
  await site.post('/testimonials', { name: 'Maya', text: 'Kind people', hasAgreed: true });
  await site.post('/posts', { kind: 'NEWS', title: 'New ward', body: 'Open now', show: 'NOW' });
  await site.post('/posts', { kind: 'NEWS', title: 'Secret plan', body: 'x', show: 'NO' });
  const page = await newPage(site, 'All', [{ type: 'DOCTORS' }, { type: 'DOCTORS', departmentId: department.id }, { type: 'TESTIMONIALS' }, { type: 'NEWS' }]);
  await site.post(`/pages/${page.id}/publish`);
  const answer = await site.visit('/pages/all');
  const [all, eyes, said, news] = answer.page.sections;
  assert.deepEqual([all.doctors.length, eyes.doctors.map((doctor) => doctor.name)], [2, ['Dr Eye']]);
  assert.deepEqual(Object.keys(eyes.doctors[0]), ['name', 'specialty', 'qualification', 'department', 'hours']);
  assert.deepEqual([said.testimonials.length, news.posts.map((post) => post.title)], [1, ['New ward']]);
  assert.ok(!/734|Secret|hospital\.test/.test(JSON.stringify(answer)));
});

test('news comes out when it is time', async () => {
  const site = await newSite();
  const post = (values) => site.post('/posts', { kind: 'NOTICE', title: 'Eye camp', body: 'On Saturday.\n\nBring old glasses.', show: 'NOW', ...values });
  const { post: now } = await post();
  assert.deepEqual([now.slug, now.state], ['eye-camp', 'PUBLISHED']);
  const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const { post: later } = await post({ show: 'LATER', publishedAt: soon });
  assert.deepEqual([later.slug, later.state], ['eye-camp-2', 'WAITING']);
  const { post: draft } = await post({ title: 'Draft', show: 'NO' });
  const titles = async () => (await site.visit('/news')).posts.map((entry) => entry.slug);
  assert.deepEqual(await titles(), ['eye-camp']);
  assert.equal((await site.visit('/news/eye-camp-2')).status, 404);
  assert.equal((await site.get('/preview/news/eye-camp-2')).post.title, 'Eye camp');
  assert.equal((await site.get('/preview/news')).posts.length, 3);

  await prisma.sitePost.update({ where: { id: later.id }, data: { publishedAt: new Date() } });
  assert.deepEqual(await titles(), ['eye-camp-2', 'eye-camp']);
  assert.deepEqual((await site.visit()).site.page.news.map((entry) => [entry.slug, entry.body]), [['eye-camp-2', undefined], ['eye-camp', undefined]]);

  // Saved again, it keeps its day and its address
  const { post: edited } = await site.put(`/posts/${now.id}`, { ...now, title: 'Eye camp in May', show: 'NOW' });
  assert.deepEqual([edited.publishedAt, edited.slug, edited.title], [now.publishedAt, 'eye-camp', 'Eye camp in May']);
  await site.put(`/posts/${now.id}`, { ...edited, show: 'NO' });
  assert.deepEqual(await titles(), ['eye-camp-2']);
  assert.deepEqual((await site.get('/posts')).rows.map((entry) => entry.state), ['DRAFT', 'DRAFT', 'PUBLISHED']);

  for (const wrong of [{ kind: 'GOSSIP' }, { title: ' ' }, { body: '' }, { show: 'LATER' }, { show: 'LATER', publishedAt: 'soon' }, { show: true }, { pictureId: 999999 }, { pictureId: 'x' }]) {
    assert.equal((await post(wrong)).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await site.remove(`/posts/${draft.id}`)).status, 200);
  assert.equal((await site.remove(`/posts/${draft.id}`)).status, 404);
});

test('older news stands on the pages behind the first', async () => {
  const site = await newSite();
  const day = 24 * 60 * 60 * 1000;
  const posts = Array.from({ length: 61 }, (_, index) => ({ hospitalId: site.hospitalId, kind: 'NEWS', slug: `n-${index}`, title: `News ${index}`, body: 'x', publishedAt: new Date(Date.now() - (index + 1) * day) }));
  await prisma.sitePost.createMany({ data: posts });
  const first = await site.visit('/news');
  assert.deepEqual([first.posts.length, first.hasOlder, first.posts[0].slug], [60, true, 'n-0']);
  const second = await site.visit('/news?page=2');
  assert.deepEqual([second.posts.map((post) => post.slug), second.hasOlder], [['n-60'], false]);
  for (const odd of ['x', '0', '-1', '1.5']) assert.equal((await site.visit(`/news?page=${odd}`)).posts[0].slug, 'n-0', odd);
  for (const far of ['3', '999999999']) assert.deepEqual((await site.visit(`/news?page=${far}`)).posts, [], far);
});

test('pictures and files: checked, named, and kept while something shows them', async () => {
  const site = await newSite();
  const add = (bytes, fields = {}) => site.post('/files', upload(bytes, { name: 'Front door', ...fields }));
  assert.equal((await add('<svg onload="alert(1)"/>')).status, 400);
  assert.equal((await add(PNG, { name: '' })).status, 400);
  assert.equal((await add(Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]))).status, 400);
  const broken = new FormData();
  broken.append('file', new Blob([PNG]), 'door\0.png'); // a form that can't be read to its end
  assert.equal((await site.post('/files', broken)).status, 400);
  const { status, file } = await add(PNG, { alt: 'The front door' });
  assert.equal(status, 201);
  assert.match(file.key, /^[0-9a-f]{32}\.png$/);
  const { file: form } = await add(PDF, { name: 'Admission form' });
  assert.deepEqual([file.isPicture, form.isPicture], [true, false]);
  assert.equal((await site.post('/posts', { kind: 'NEWS', title: 'x', body: 'x', show: 'NO', pictureId: form.id })).status, 400, 'a PDF is no picture');

  const page = await newPage(site, 'Pictures', [
    { type: 'FEATURE', text: 'Our door', pictureId: file.id, side: 'RIGHT' },
    { type: 'FILES', items: [{ fileId: form.id, label: 'To fill in' }] },
  ]);
  await site.post(`/pages/${page.id}/publish`);
  const [feature, downloads] = (await site.visit('/pages/pictures')).page.sections;
  assert.deepEqual(feature.picture, { key: file.key, alt: 'The front door' });
  assert.deepEqual(downloads.items, [{ label: 'To fill in', file: { key: form.key, name: 'Admission form', fileSize: PDF.length } }]);

  // Used in the draft or in what visitors see, it stays
  await site.put(`/pages/${page.id}`, { ...page, sections: [TEXT] });
  assert.equal((await site.remove(`/files/${file.id}`)).code, 'FILE_IN_USE');
  await site.post(`/pages/${page.id}/publish`);
  const { post } = await site.post('/posts', { kind: 'NEWS', title: 'Door', body: 'x', show: 'NOW', pictureId: file.id });
  assert.deepEqual((await site.visit('/news/door')).post.picture, { key: file.key, alt: 'The front door' });

  await assert.rejects(site.visit(`/files/${file.key}`), SyntaxError); // a picture, not an answer in JSON
  const { openFile } = await import('../src/services/hospital/siteFile.service.js');
  const savedAs = async (name) => {
    await site.put(`/files/${form.id}`, { name });
    return (await openFile(site.hospitalId, form.key)).fileName;
  };
  assert.deepEqual([await savedAs('Form.PDF'), await savedAs('Admission form')], ['Form.PDF', 'Admission form.pdf']);

  // None of it is given out while the web page is offline
  await site.patch('', { isPublished: false });
  for (const path of ['/pages/pictures', '/news', '/news/door', `/files/${file.key}`]) assert.equal((await site.visit(path)).status, 404, path);

  assert.equal((await site.remove(`/files/${file.id}`)).code, 'FILE_IN_USE');
  await site.remove(`/posts/${post.id}`);
  assert.equal((await site.remove(`/files/${file.id}`)).status, 200);
  assert.deepEqual((await site.get('/files')).files.map((entry) => entry.name), ['Admission form']);
  assert.equal((await site.put(`/files/${form.id}`, { name: 'The form' })).file.name, 'The form');
});

test('another hospital’s picture can’t be put on a page', async () => {
  const [mine, theirs] = [await newSite(), await newSite()];
  const { file } = await theirs.post('/files', upload(PNG, { name: 'Theirs' }));
  const page = await newPage(mine, 'Taken', [{ type: 'FEATURE', text: 'x', pictureId: file.id }]);
  assert.equal((await mine.post(`/pages/${page.id}/publish`)).code, 'PAGE_HAS_GAPS');
  assert.equal((await mine.get('/preview/pages/taken')).page.sections[0].picture, null);
  assert.equal((await mine.visit(`/files/${file.key}`)).status, 404);
  const theirPage = await newPage(theirs, 'Their page', [TEXT]);
  await theirs.post(`/pages/${theirPage.id}/publish`);
  const linking = await newPage(mine, 'Linking', [{ type: 'CALL', text: 'x', link: { label: 'x', to: `page:${theirPage.id}` } }]);
  await mine.post(`/pages/${linking.id}/publish`);
  assert.equal((await mine.visit('/pages/linking')).page.sections[0].link, null);
});

test('visitors write to the hospital, if it wants that', async () => {
  const closed = await newSite();
  const words = { name: 'Maya', phone: '98-0000 0000', text: 'My knee hurts. Whom should I see?' };
  assert.equal((await closed.write(words)).status, 409);

  const site = await newSite({ takesMessages: true });
  for (const wrong of [{ name: '' }, { phone: '' }, { phone: 'call me' }, { text: '' }, { text: 'x'.repeat(2001) }, { email: 'nobody' }, { text: { $ne: 1 } }]) {
    assert.equal((await site.write({ ...words, ...wrong })).status, 400, JSON.stringify(wrong).slice(0, 50));
  }
  assert.equal((await site.write({ ...words, website: 'http://spam.test' })).status, 201, 'a program is not told');
  assert.equal((await site.get('/messages')).total, 0);
  assert.equal((await site.write(words)).status, 201);
  await site.write({ ...words, name: 'Hari', email: 'Hari@Home.test', phone: '९८४१-००००००' });
  const { rows } = await site.get('/messages');
  assert.deepEqual(rows.map((row) => [row.name, row.phone, row.email, row.answeredAt]), [['Maya', '9800000000', null, null], ['Hari', '9841000000', 'hari@home.test', null]]);
  const { rows: notices } = await site.admin.get('/hospital/notifications');
  assert.deepEqual([notices.length, notices[0].page], [2, 'WEBSITE_MESSAGES']);
  assert.ok(!notices[0].text.includes('knee'));

  await site.patch(`/messages/${rows[0].id}`, { isAnswered: true });
  const { rows: after } = await site.get('/messages');
  assert.deepEqual(after.map((row) => [row.name, row.answeredBy?.name ?? null]), [['Hari', null], ['Maya', 'Asha Rai']]);
  assert.equal((await site.get('/overview')).overview.counts.messages, 1);
  await site.remove(`/messages/${rows[0].id}`);
  assert.equal((await site.get('/messages')).total, 1);
  const log = await prisma.auditEntry.findMany({ where: { hospitalId: site.hospitalId } });
  assert.ok(!JSON.stringify(log).includes('knee'));
  await site.patch('', { isPublished: false });
  assert.equal((await site.write(words)).status, 404);
});

test('the overview knows what is done', async () => {
  const { admin } = await newHospital();
  const done = async () => (await admin.get('/hospital/website/overview')).overview.steps.filter((step) => step.isDone).map((step) => step.key);
  assert.deepEqual(await done(), []);
  const ours = { design: 'BOARD', color: '#0B5D4B', accent: '#D9930D', themeMode: 'LIGHT' };
  await admin.put('/hospital/website/look', { ...ours, design: 'NIGHT' });
  assert.deepEqual(await done(), ['LOOK']);
  await admin.put('/hospital/website/look', ours);
  await admin.put('/hospital/website/cover', upload(PNG, {}));
  assert.deepEqual(await done(), ['PICTURE'], 'a picture is not a look');
  const { website } = await admin.get('/hospital/website');
  await admin.put('/hospital/website', { ...website, headline: 'Care', intro: 'In Butwal', showDoctors: true });
  await admin.post('/hospital/website/faqs', { question: 'When?', answer: 'Now' });
  assert.deepEqual(await done(), ['WORDS', 'LOOK', 'PICTURE', 'DOCTORS', 'QUESTIONS'], 'with words and a picture, our look is the one they want');
  await newDoctor(admin);
  assert.deepEqual(await done(), ['WORDS', 'LOOK', 'PICTURE', 'DOCTORS', 'HOURS', 'QUESTIONS']);
});

test('only the admin works on pages, news, files and messages', async () => {
  const site = await newSite();
  for (const role of ['DOCTOR', 'RECEPTIONIST']) {
    const { me } = await newStaff(site.admin, role);
    for (const path of ['/overview', '/pages', '/posts', '/files', '/messages', '/preview']) assert.equal((await me.get(`/hospital/website${path}`)).status, 403, path);
    assert.equal((await me.put('/hospital/website/look', {})).status, 403);
    assert.equal((await me.post('/hospital/website/pages', { title: 'Mine' })).status, 403);
  }
});
