import * as store from '../../services/hospital/store.service.js';
import * as requests from '../../services/hospital/storeRequest.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The general store. A change answers with the item or the request it was about. */

const id = (req, name) => Number(req.params[name]);
const read = (what) => asyncHandler(async (req, res) => res.status(200).json({ success: true, ...(await what(req)) }));

/** GET /store/items?list=ALL|LOW|EXPIRING|OFF&category=&search=&page= */
export const getItems = read((req) => store.listItems(req.hospital.id, req.query));
export const getOneItem = read(async (req) => ({ item: await store.getItem(req.hospital.id, id(req, 'storeItemId')) }));
export const getAlerts = read((req) => store.storeAlerts(req.hospital.id));
/** GET /store/shelf?category= — everything there is, to be counted */
export const getShelf = read(async (req) => ({ batches: await store.readShelf(req.hospital.id, req.query) }));

const withItem = (status, message, change, param) =>
  asyncHandler(async (req, res) => {
    const itemId = await change(req.user, ...(param ? [id(req, param)] : []), req.body || {});
    res.status(status).json({ success: true, message, item: await store.getItem(req.hospital.id, itemId) });
  });
export const postItem = withItem(201, 'Added to the store', store.addItem);
export const putItem = withItem(200, 'Saved', store.changeItem, 'storeItemId');
export const postStock = withItem(201, 'Added to the stock', store.putIn, 'storeItemId');
export const postThrownAway = withItem(201, 'Taken out of the stock', store.throwAway, 'storeBatchId');
export const postReturn = withItem(201, 'Back in the store', store.takeBack, 'storeMovementId');

export const postDelivery = asyncHandler(async (req, res) => {
  const delivery = await store.takeGoods(req.user, req.body || {});
  res.status(201).json({ success: true, message: `Delivery ${delivery.deliveryNo} added to the store`, delivery });
});

export const postCount = asyncHandler(async (req, res) => {
  const different = await store.countShelf(req.user, req.body || {});
  res.status(201).json({ success: true, message: different ? `Count saved, ${different} corrected` : 'Count saved, everything was right', different });
});

/** GET /store/requests?list=OPEN|COMING|CLOSED&mine=true&page= */
export const getRequests = read((req) => requests.listRequests(req.user, req.query));
export const getOneRequest = read(async (req) => ({ request: await requests.getRequest(req.user, id(req, 'storeRequestId')) }));
export const getChoices = read((req) => requests.readChoices(req.hospital.id));

const withRequest = (status, message, change, param) =>
  asyncHandler(async (req, res) => {
    const requestId = await change(req.user, ...(param ? [id(req, param)] : []), req.body || {});
    res.status(status).json({ success: true, message, request: await requests.getRequest(req.user, requestId) });
  });
export const postRequest = withRequest(201, 'The store has been asked', requests.askStore);
export const approve = withRequest(200, 'Request approved', requests.approveRequest, 'storeRequestId');
export const give = withRequest(201, 'Given out', requests.giveOut, 'storeRequestId');
export const refuse = withRequest(200, 'Request closed', requests.refuseRequest, 'storeRequestId');
export const cancel = withRequest(200, 'Request cancelled', requests.cancelRequest, 'storeRequestId');
export const receive = withRequest(200, 'Received', requests.receiveHandover, 'handedOverId');
