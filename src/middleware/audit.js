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
      // The router takes HEAD for GET, and doesn't mind capitals: what is looked up here must not either.
      method: req.method === 'HEAD' ? 'GET' : req.method,
      path: `${req.baseUrl.toLowerCase()}${req.route?.path ?? ''}`.replace('/api/hospital', '').replace(/(.)\/$/, '$1'),
      address: req.originalUrl.split('?')[0].replace(/^.*?\/api\/hospital/i, ''),
      about: res.locals.auditedAs,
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
  // A file is sent without res.json. Also when the reader hangs up on the last of it.
  res.once('close', () => {
    if (!isWritten && res.headersSent && res.statusCode < 400) write(null).catch(report);
  });
  next();
};
