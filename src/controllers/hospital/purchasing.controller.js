import { getDelivery, listDeliveries, takeDelivery } from '../../services/hospital/delivery.service.js';
import { closePurchase, createPurchase, getPurchase, listPurchases } from '../../services/hospital/purchase.service.js';
import { cancelSupplierPayment, createSupplier, getSupplier, listSuppliers, paySupplier, updateSupplier } from '../../services/hospital/supplier.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Suppliers, orders to them, what they deliver and what they are paid. */

const id = (req, name) => Number(req.params[name]);

export const getSuppliers = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listSuppliers(req.hospital.id, req.query)) });
});

export const getOneSupplier = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, supplier: await getSupplier(req.hospital.id, id(req, 'supplierId')) });
});

export const addSupplier = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Supplier added', supplier: await createSupplier(req.hospital.id, req.body || {}) });
});

export const editSupplier = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Supplier saved', supplier: await updateSupplier(req.hospital.id, id(req, 'supplierId'), req.body || {}) });
});

export const addPayment = asyncHandler(async (req, res) => {
  const supplier = await paySupplier(req.user, id(req, 'supplierId'), req.body || {});
  res.status(201).json({ success: true, message: req.body.kind === 'CREDIT' ? 'Credit added' : 'Payment added', supplier });
});

export const cancelPayment = asyncHandler(async (req, res) => {
  const supplier = await cancelSupplierPayment(req.user, id(req, 'supplierId'), id(req, 'supplierPaymentId'), req.body || {});
  res.status(200).json({ success: true, message: 'Cancelled. It no longer counts.', supplier });
});

export const getOrders = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listPurchases(req.user, req.query)) });
});

export const getOrder = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, order: await getPurchase(req.user, id(req, 'purchaseId')) });
});

export const addOrder = asyncHandler(async (req, res) => {
  const order = await createPurchase(req.user, req.body || {});
  res.status(201).json({ success: true, message: `Order ${order.orderNo} saved`, order });
});

export const closeOrder = asyncHandler(async (req, res) => {
  const order = await closePurchase(req.user, id(req, 'purchaseId'), req.body || {});
  res.status(200).json({ success: true, message: order.status === 'CANCELLED' ? 'Order cancelled' : 'Order closed', order });
});

export const getDeliveries = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listDeliveries(req.user, req.query)) });
});

export const getOneDelivery = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, delivery: await getDelivery(req.user, id(req, 'deliveryId')) });
});

export const addDelivery = asyncHandler(async (req, res) => {
  const delivery = await takeDelivery(req.user, req.body || {});
  res.status(201).json({ success: true, message: `Delivery ${delivery.deliveryNo} added to stock`, delivery });
});
