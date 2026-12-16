import { writeRequest } from '../services/hospital/audit.service.js';

const report = (error) => console.error('A request could not be written into the audit log:', error);

/**
 * Write what people do into the hospital's audit log (services/hospital/audit.service.js).
 * Use after kybGate, before the routes: which one a request matched is only known once
 * it answers, so the entry is written then, just before the answer leaves.
 */
export const audit = (req, res, next) => {
  const write = (answer) =>
    writeRequest({
      user: req.user,
      method: req.method,
      path: `${req.baseUrl}${req.route?.path ?? ''}`.replace('/api/hospital', '').replace(/(.)\/$/, '$1'),
      address: req.originalUrl.split('?')[0].replace('/api/hospital', ''),
      params: req.params,
      body: req.body,
      answer,
      ip: req.ip,
    });

  const { json } = res;
  let isWritten = false;
  res.json = (answer) => {
    if (isWritten || res.statusCode >= 400) return json.call(res, answer);
    isWritten = true;
    write(answer)
      .catch(report)
      .then(() => json.call(res, answer))
      .catch(next);
    return res;
  };
  // A file is sent without res.json.
  res.once('finish', () => {
    if (!isWritten && res.statusCode < 400) write(null).catch(report);
  });
  next();
};
