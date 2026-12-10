const { app } = require('electron');
const path = require('node:path');
const { registerCaptureTools } = require('./capture-tools.cjs');

const mode = process.argv[2];
const directory = process.env.MXCHAT_CAPTURE_SESSION;
if (!directory || !path.isAbsolute(directory) || !['capture', 'long', 'edit'].includes(mode)) app.exit(2);
else {
  app.setPath('userData', directory);
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const capture = registerCaptureTools(() => null, () => false);
    try {
      let result;
      if (mode !== 'edit') result = await capture.start({ long: mode === 'long' });
      else {
        const chunks = [];
        let size = 0;
        for await (const value of process.stdin) {
          size += value.length;
          if (size > 24 * 1024 * 1024) throw Error('图片超过编辑大小限制');
          chunks.push(value);
        }
        result = await capture.edit(`data:image/png;base64,${Buffer.concat(chunks).toString('base64')}`);
      }
      if (result) await new Promise((resolve, reject) => process.stdout.write(Buffer.from(result), error => error ? reject(error) : resolve()));
      app.exit(0);
    } catch (error) {
      console.error(error.message);
      app.exit(1);
    } finally { capture.close(); }
  }).catch(() => app.exit(1));
}
