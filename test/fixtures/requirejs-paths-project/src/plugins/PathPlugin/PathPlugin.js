/*globals define*/
/*eslint-env node, browser*/

define([
  "plugin/PluginConfig",
  "plugin/PluginBase",
  "text!./metadata.json",
  "webdot-fixture-lib/greeting",
], function (PluginConfig, PluginBase, pluginMetadata, greeting) {
  "use strict";

  pluginMetadata = JSON.parse(pluginMetadata);

  function PathPlugin() {
    PluginBase.call(this);
    this.pluginMetadata = pluginMetadata;
  }

  PathPlugin.metadata = pluginMetadata;
  PathPlugin.prototype = Object.create(PluginBase.prototype);
  PathPlugin.prototype.constructor = PathPlugin;

  PathPlugin.prototype.main = function (callback) {
    this.createMessage(this.rootNode, greeting.text);
    this.result.setSuccess(true);
    callback(null, this.result);
  };

  return PathPlugin;
});
