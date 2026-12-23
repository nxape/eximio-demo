import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const express = require('express');
const Layer = require('express/lib/router/layer.js');
const INSTALLED = Symbol.for('eximio.asyncErrors.installed');
function reasonOf(err) {
  return err || new Error('Rejected promise');
}
function forwardRejection(ret, next) {
  if (ret && typeof ret.then === 'function') ret.then(undefined, (err) => next(reasonOf(err)));
}
function handleRequest(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next();
  let ret;
  try {
    ret = fn(req, res, next);
  } catch (err) {
    return next(err);
  }
  return forwardRejection(ret, next);
}
function handleError(error, req, res, next) {
  const fn = this.handle;
  if (fn.length !== 4) return next(error);
  let ret;
  try {
    ret = fn(error, req, res, next);
  } catch (err) {
    return next(err);
  }
  return forwardRejection(ret, next);
}
export function installAsyncErrorForwarding() {
  if (Layer.prototype[INSTALLED]) return;
  const probe = express.Router();
  probe.get('/', () => {});
  if (!(probe.stack[0] instanceof Layer) || typeof Layer.prototype.handle_request !== 'function') {
    throw new Error('El Layer de express/lib/router/layer.js no es el que usa express.Router()');
  }
  Layer.prototype.handle_request = handleRequest;
  Layer.prototype.handle_error = handleError;
  Layer.prototype[INSTALLED] = true;
}
