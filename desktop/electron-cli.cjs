'use strict';

// Keep Electron's own argument handling, binary verification and signal forwarding.
require('./cache-root.cjs').configureToolCache();
require('electron/cli.js');
