param([string]$ImagePath, [switch]$Server)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Console]::OutputEncoding
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await-Operation($Operation, $ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
  if ($null -ne $language) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language) }
}

function Read-ImageText($ImagePath) {
  if ($null -eq $engine) { throw 'NO_OCR_LANGUAGE' }
  $resolvedImagePath = (Resolve-Path -LiteralPath $ImagePath).ProviderPath.Replace('/', '\')
  $file = Await-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($resolvedImagePath)) ([Windows.Storage.StorageFile])
  $stream = Await-Operation ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  try {
    $decoder = Await-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    # Only reduce excessively wide images. Long screenshots retain their text size.
    $scale = [Math]::Min(1, $limit / [double]$decoder.PixelWidth)
    $width = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelWidth * $scale))
    $height = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelHeight * $scale))
    $overlap = [int][Math]::Min(256, [Math]::Floor($limit / 8))
    $step = $limit - $overlap
    $lines = [System.Collections.Generic.List[object]]::new()
    for ($top = 0; $top -lt $height; $top += $step) {
      $tileHeight = [uint32][Math]::Min($limit, $height - $top)
      $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
      $transform.ScaledWidth = $width; $transform.ScaledHeight = $height
      $bounds = [Windows.Graphics.Imaging.BitmapBounds]::new()
      $bounds.X = 0; $bounds.Y = $top; $bounds.Width = $width; $bounds.Height = $tileHeight
      $transform.Bounds = $bounds
      $bitmap = Await-Operation ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore, $transform, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $result = Await-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        foreach ($line in $result.Lines) {
          $minY = [double]::PositiveInfinity; $maxY = 0; $left = [double]::PositiveInfinity
          foreach ($word in $line.Words) {
            $r = $word.BoundingRect
            $minY = [Math]::Min($minY, $r.Y); $maxY = [Math]::Max($maxY, $r.Y + $r.Height); $left = [Math]::Min($left, $r.X)
          }
          $center = ($minY + $maxY) / 2
          # Each overlap has one owner by position, not text. Repeated real lines survive.
          if ($top -gt 0 -and $center -lt $overlap / 2) { continue }
          if ($top + $tileHeight -lt $height -and $center -ge $tileHeight - $overlap / 2) { continue }
          $lines.Add([pscustomobject]@{ text = $line.Text; y = $top + $minY; x = $left })
        }
      } finally { $bitmap.Dispose() }
      if ($top + $tileHeight -ge $height) { break }
    }
    $text = ($lines | Sort-Object y,x | ForEach-Object { $_.text }) -join "`n"
    @{ text = $text }
  } finally { $stream.Dispose() }
}

if ($Server) {
  while ($null -ne ($line = [Console]::ReadLine())) {
    try {
      $request = ConvertFrom-Json -InputObject $line
      $response = Read-ImageText $request.imagePath
    } catch {
      $response = @{ error = $(if ($_.Exception.Message -eq 'NO_OCR_LANGUAGE') { 'NO_OCR_LANGUAGE' } else { 'OCR_FAILED' }) }
    }
    [Console]::WriteLine(($response | ConvertTo-Json -Compress))
  }
} else {
  Read-ImageText $ImagePath | ConvertTo-Json -Compress
}
