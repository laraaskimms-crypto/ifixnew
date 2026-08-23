require('./offline-core.test.cjs');
const { app } = require('electron');
app.whenReady().then(() => app.quit());
