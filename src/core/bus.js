/* bus.js — tiny app-wide event bus. */

var handlers = {};

export var bus = {
  on: function (evt, fn) { (handlers[evt] || (handlers[evt] = [])).push(fn); },
  emit: function (evt, data) {
    var list = handlers[evt];
    if (!list) return;
    for (var i = 0; i < list.length; i++) list[i](data);
  }
};
