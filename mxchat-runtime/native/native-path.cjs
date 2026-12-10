const path = require('node:path');
// Windows child processes cannot read scripts inside Electron's virtual archive.
function nativeScript(name) {
  return path.join(__dirname,name).replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked');
}
module.exports={nativeScript};
