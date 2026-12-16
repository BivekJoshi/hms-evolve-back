/**
 * Ready-made pages a hospital can start from. They arrive as drafts. What only the
 * hospital knows is marked ⟦like this⟧, and a page with such a mark can't be published
 * (gapsIn in utils/siteSections.js). Nothing here may promise something in the
 * hospital's name that it did not say itself.
 */

const CONTACT = { type: 'CONTACT', title: 'How to reach us', ground: 'TINT' };

export const STARTERS = {
  home: {
    title: 'Front page',
    about: 'Extra sections for your front page: how a visit works, and a word to patients.',
    sections: () => [
      {
        type: 'STEPS',
        title: 'How a visit works',
        ground: 'TINT',
        items: [
          { title: 'Come to the front desk', text: 'Tell us whom you want to see, or what troubles you. You get a token with your number.' },
          { title: 'Wait for your number', text: 'It shows on the screen in the waiting room, with the room to go to.' },
          { title: 'See the doctor', text: 'Bring old reports, and the medicines you take.' },
          { title: 'Tests and medicines', text: 'The laboratory and the pharmacy get what the doctor ordered. You need not carry papers from desk to desk.' },
        ],
      },
    ],
  },
  about: {
    title: 'About us',
    about: 'Who you are, since when, and what you stand for.',
    sections: ({ name, city }) => [
      { type: 'TEXT', title: 'Who we are', text: `${name} has been caring for people${city ? ` in ${city}` : ''} since ⟦year⟧.\n\n⟦Two or three sentences: how the hospital began, and for whom it is there.⟧` },
      { type: 'FIGURES', title: 'The hospital in numbers', ground: 'COLOR', items: [{ value: '⟦number⟧', label: 'beds' }, { value: '⟦number⟧', label: 'doctors' }, { value: '⟦number⟧', label: 'patients a year' }] },
      { type: 'DOCTORS', title: 'Our doctors' },
      CONTACT,
    ],
  },
  services: {
    title: 'Our services',
    about: 'What patients can come to you for, one card for each.',
    sections: () => [
      {
        type: 'CARDS',
        title: 'What we do',
        items: [
          { title: 'Doctors by appointment', text: '⟦Which specialists see patients, and on which days⟧' },
          { title: 'Emergency', text: '⟦When the emergency room is open, and what it can treat⟧' },
          { title: 'Laboratory', text: '⟦Which tests are done here, and when reports are ready⟧' },
          { title: 'X-ray and ultrasound', text: '⟦Which pictures you take, and on which days⟧' },
          { title: 'Pharmacy', text: '⟦When the pharmacy is open⟧' },
          { title: 'Wards', text: '⟦Which rooms there are⟧' },
        ],
      },
      { type: 'CALL', title: null, ground: 'COLOR', text: 'Not sure who can help you? Ask our front desk.', link: { label: 'How to reach us', to: '#contact' } },
    ],
  },
  visitors: {
    title: 'For patients and visitors',
    about: 'What to bring, visiting hours, and how going home works.',
    sections: () => [
      { type: 'TEXT', title: 'What to bring', text: '- Old reports, X-rays and prescriptions\n- The medicines you take now\n- Your insurance card, if you have one\n- The phone number of someone we can call' },
      { type: 'TEXT', title: 'Visiting hours', ground: 'TINT', text: '⟦For example: every day from 4 to 6 PM, two visitors at a time.⟧\n\nPlease wash your hands before and after a visit, and stay at home if you have a cold or a fever.' },
      { type: 'STEPS', title: 'Going home', items: [{ title: 'The doctor decides', text: 'You get a summary of your stay, and your medicines for home.' }, { title: 'The bill', text: 'The billing desk makes the final bill and takes off what you paid before.' }, { title: 'Your next visit', text: 'The front desk books it before you leave.' }] },
      CONTACT,
    ],
  },
  privacy: {
    title: 'Privacy',
    about: 'What happens with what people tell you through this page.',
    sections: ({ name }) => [
      {
        type: 'TEXT',
        title: null,
        text: `This page is run by ${name}.\n\n## When you read this page\n\nIt sets no cookies for advertising and does not follow you to other pages.\n\n## When you write to us\n\nWe keep your name, your phone number and your message so that we can answer you. ⟦Who reads the messages, and after how long you delete them⟧\n\n## When you are our patient\n\nYour medical record is not on this page. Only the people who treat you can open it.\n\n## Your questions\n\n⟦Whom to ask, with a phone number or an email address⟧`,
      },
    ],
  },
};
