import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import routes from './routes/index.js';
import { checkRequest, readJson } from './middleware/cleanInput.js';
import { notFound, errorHandler } from './middleware/errorMiddleware.js';
import { refuseOtherSites } from './middleware/originCheck.js';

const app = express();

app.set('trust proxy', env.trustProxyHops);
app.use(helmet());
app.use(cors({ origin: env.clientUrl, credentials: true }));
app.use(refuseOtherSites);
app.use(cookieParser());
app.use(readJson, checkRequest);

// Answers hold patients' details: a shared computer's browser must not keep copies.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', routes);

app.use(notFound);
app.use(errorHandler);

export default app;
