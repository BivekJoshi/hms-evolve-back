/**
 * The surgical safety checklist, after the World Health Organization's. Read out in
 * the room at three moments. What was confirmed is kept with its words, so changing
 * a line here doesn't change what was recorded before.
 */
export const SURGERY_CHECKS = {
  SIGN_IN: [
    ['identity', 'The patient has confirmed their name, the operation, the side and their consent'],
    ['site', 'The side or part is marked, or there is none to mark'],
    ['anaesthetic', 'The anaesthetic machine and medicines have been checked'],
    ['oximeter', 'The pulse oximeter is on the patient and works'],
    ['allergies', 'Known allergies have been read out'],
    ['airway', 'A difficult airway has been considered, and help and equipment are ready if needed'],
    ['blood', 'The risk of losing more than 500 ml of blood has been considered, and drips and blood are ready if needed'],
  ],
  TIME_OUT: [
    ['team', 'Everyone has said their name and role'],
    ['patient', 'The patient, the operation and the side have been read out, and all agree'],
    ['antibiotic', 'An antibiotic was given within the last hour, or none is needed'],
    ['surgeon', 'The surgeon has said what the critical steps are, how long it takes and how much blood may be lost'],
    ['anaesthetist', 'The anaesthetist has said what to watch for in this patient'],
    ['nurse', 'The nurse has confirmed that the instruments are sterile and ready'],
    ['pictures', 'The pictures needed are on show, or none are needed'],
  ],
  SIGN_OUT: [
    ['operation', 'The operation that was done has been named and written down'],
    ['counts', 'Instruments, swabs and needles have been counted, and none is missing'],
    ['specimens', 'Specimens are labelled with the patient’s name, or there are none'],
    ['equipment', 'Problems with equipment have been noted, or there were none'],
    ['recovery', 'What matters for this patient’s recovery has been said'],
  ],
};

export const toChecklist = () => Object.fromEntries(Object.entries(SURGERY_CHECKS).map(([step, items]) => [step, items.map(([key, text]) => ({ key, text }))]));
