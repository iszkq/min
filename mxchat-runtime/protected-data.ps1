param([ValidateSet('protect','unprotect')][string]$Operation)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.Security
  $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
  $entropy = [Text.Encoding]::UTF8.GetBytes('org.mxchat.desktop.protected-data.v1')
  if ($Operation -eq 'protect') {
    $resultBytes = [Security.Cryptography.ProtectedData]::Protect($inputBytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  } else {
    $resultBytes = [Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  }
  [Console]::Out.Write([Convert]::ToBase64String($resultBytes))
  [Array]::Clear($inputBytes, 0, $inputBytes.Length)
  [Array]::Clear($resultBytes, 0, $resultBytes.Length)
} catch {
  [Console]::Error.Write('Windows protected data operation failed')
  exit 1
}
