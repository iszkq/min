const path = require('node:path')
const { executeAppBuilder } = require('builder-util')
const { productName, version } = require('../package.json')

function setWindowsExeResources (exe) {
  // Renaming electron.exe doesn't change its embedded icon or version metadata.
  const args = [
    path.resolve(exe),
    '--set-icon', path.resolve(__dirname, '../icons/icon256.ico'),
    '--set-version-string', 'ProductName', productName,
    '--set-version-string', 'FileDescription', productName,
    '--set-version-string', 'InternalName', productName,
    '--set-version-string', 'OriginalFilename', productName + '.exe',
    '--set-file-version', version,
    '--set-product-version', version
  ]
  return executeAppBuilder(['rcedit', '--args', JSON.stringify(args)])
}

module.exports = setWindowsExeResources
