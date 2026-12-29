/**
 * Socket.IO real-time event broadcaster (replaces Firebase Realtime Database / listeners).
 */

let ioInstance = null;

function setSocketIO(io) {
  ioInstance = io;
}

function getSocketIO() {
  return ioInstance;
}

function emitToUser(uid, eventName, payload) {
  if (!ioInstance || !uid) return;
  ioInstance.to(`user:${uid}`).emit(eventName, payload);
}

function emitToDelivery(deliveryId, eventName, payload) {
  if (!ioInstance || !deliveryId) return;
  ioInstance.to(`delivery:${deliveryId}`).emit(eventName, payload);
}

function emitGlobal(eventName, payload) {
  if (!ioInstance) return;
  ioInstance.emit(eventName, payload);
}

module.exports = { setSocketIO, getSocketIO, emitToUser, emitToDelivery, emitGlobal };
