# The words in pictures, read by the OCR engine Windows has (Windows.Media.Ocr), for the key
# clips' last check (scripts/record-keys.mjs reads every frame of a clip before keeping it).
#
#   powershell -NoProfile -File ocr-frames.ps1 -Probe            the languages it reads, or exit 2
#   powershell -NoProfile -File ocr-frames.ps1 -Folder <folder>  every .png and .jpg in it, by name
#
# What it reads goes to standard output only, one line a picture: the file's name, a tab, and
# the words as UTF-8 in base64, so no console code page can change them. Nothing is written
# to disk, and the caller never prints it. Each picture is read in every language installed
# for OCR, and the words of each are given together.
param([string]$Folder, [switch]$Probe)
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
} catch {
  [Console]::Error.WriteLine('Windows OCR is not reachable here (Windows.Media.Ocr).')
  exit 2
}
$languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages)
if ($languages.Count -eq 0) {
  [Console]::Error.WriteLine('Windows OCR has no language installed (Settings > Time & language > Language).')
  exit 2
}
if ($Probe) {
  $languages | ForEach-Object { $_.LanguageTag }
  exit 0
}
if (-not $Folder -or -not (Test-Path -LiteralPath $Folder -PathType Container)) {
  [Console]::Error.WriteLine('No folder of pictures to read.')
  exit 1
}

# WinRT's asynchronous calls, waited for: Windows PowerShell 5.1 has no await.
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-Result($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}

$engines = @($languages | ForEach-Object { [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($_) } | Where-Object { $_ })
$utf8 = New-Object System.Text.UTF8Encoding($false)
$pictures = Get-ChildItem -LiteralPath $Folder -File | Where-Object { $_.Extension -in '.png', '.jpg', '.jpeg' } | Sort-Object Name
foreach ($picture in $pictures) {
  $file = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($picture.FullName)) ([Windows.Storage.StorageFile])
  $stream = Wait-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $bitmap = $null
  try {
    $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    if ($bitmap.BitmapPixelFormat -ne [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8 -and $bitmap.BitmapPixelFormat -ne [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8) {
      $bitmap = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($bitmap, [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8)
    }
    $lines = foreach ($engine in $engines) {
      $result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      foreach ($line in $result.Lines) { $line.Text }
    }
    [Console]::Out.WriteLine($picture.Name + "`t" + [Convert]::ToBase64String($utf8.GetBytes(($lines -join "`n"))))
  } finally {
    if ($bitmap) { $bitmap.Dispose() }
    $stream.Dispose()
  }
}
exit 0
