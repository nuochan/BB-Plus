<#
.SYNOPSIS
    Frames one or more cropped BB-Plus screenshots onto a store-compliant 24-bit RGB PNG canvas.

.DESCRIPTION
    Produces exact-dimension, 24-bit RGB (no alpha channel) PNG slides suitable for the
    Chrome Web Store (1280x800 or 640x400), Microsoft Edge Add-ons (1280x800 or 640x480),
    and Firefox Add-ons (1280x800 recommended).

    Supports both direct CLI invocation (single slide) and JSON manifest batch mode.
    Uses built-in Windows .NET System.Drawing with no third-party dependencies.

.EXAMPLE
    .\frame-screenshots.ps1 `
        -InputPaths .\rc\general.png, .\rc\twitter_blue.png `
        -OutputPath .\framed\01-popup.png `
        -Title "Safe defaults, reversible controls" `
        -Subtitle "Mutes paid blue-check accounts by default with follower and verification skips"

.EXAMPLE
    pwsh -File .\frame-screenshots.ps1 -Manifest .\slides.json
#>
[CmdletBinding(DefaultParameterSetName = 'Single')]
param(
    [Parameter(ParameterSetName = 'Manifest', Mandatory = $true)]
    [string]$Manifest,

    [Parameter(ParameterSetName = 'Single', Mandatory = $true)]
    [string[]]$InputPaths,

    [Parameter(ParameterSetName = 'Single', Mandatory = $true)]
    [string]$OutputPath,

    [Parameter(ParameterSetName = 'Single')]
    [string]$Title = '',

    [Parameter(ParameterSetName = 'Single')]
    [string]$Subtitle = '',

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(320, 4096)]
    [int]$Width = 1280,

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(200, 4096)]
    [int]$Height = 800,

    [Parameter(ParameterSetName = 'Single')]
    [string]$Background = '#121318',

    [Parameter(ParameterSetName = 'Single')]
    [string]$BorderColor = '#2d333a',

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(0, 200)]
    [int]$Padding = 48,

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(0, 200)]
    [int]$Gap = 28,

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(0.1, 4.0)]
    [double]$MaxScale = 1.0,

    [Parameter(ParameterSetName = 'Single')]
    [ValidateRange(0, 64)]
    [int]$CornerRadius = 0,

    [Parameter(ParameterSetName = 'Single')]
    [switch]$FlatBackground
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

function ConvertFrom-HexColor {
    param([Parameter(Mandatory = $true)][string]$Hex)

    $clean = $Hex.Trim().TrimStart('#')
    if ($clean -notmatch '^[0-9A-Fa-f]{6}$') {
        throw "Invalid hex colour '$Hex'. Expected #RRGGBB."
    }

    $r = [Convert]::ToInt32($clean.Substring(0, 2), 16)
    $g = [Convert]::ToInt32($clean.Substring(2, 2), 16)
    $b = [Convert]::ToInt32($clean.Substring(4, 2), 16)
    return [System.Drawing.Color]::FromArgb(255, $r, $g, $b)
}

function Adjust-Brightness {
    param(
        [System.Drawing.Color]$Color,
        [int]$Delta
    )

    $r = [Math]::Max(0, [Math]::Min(255, $Color.R + $Delta))
    $g = [Math]::Max(0, [Math]::Min(255, $Color.G + $Delta))
    $b = [Math]::Max(0, [Math]::Min(255, $Color.B + $Delta))
    return [System.Drawing.Color]::FromArgb(255, $r, $g, $b)
}

function Resolve-RelativePath {
    param(
        [string]$BaseDir,
        [string]$PathValue
    )

    if ([System.IO.Path]::IsPathRooted($PathValue)) {
        return [System.IO.Path]::GetFullPath($PathValue)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $BaseDir $PathValue))
}

function Get-OptionalProperty {
    param(
        [object]$Object,
        [string]$Name,
        [object]$Default
    )

    if ($null -eq $Object) {
        return $Default
    }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) {
        return $Default
    }
    return $prop.Value
}

function New-RoundedRectPath {
    param(
        [int]$X,
        [int]$Y,
        [int]$Width,
        [int]$Height,
        [int]$Radius
    )

    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [Math]::Min($Radius * 2, [Math]::Min($Width, $Height))
    if ($d -le 0) {
        $path.AddRectangle([System.Drawing.Rectangle]::new($X, $Y, $Width, $Height))
        return $path
    }
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $Width - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $Width - $d, $Y + $Height - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $Height - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Render-FramedSlide {
    param(
        [string[]]$Inputs,
        [string]$Output,
        [string]$SlideTitle,
        [string]$SlideSubtitle,
        [int]$CanvasWidth,
        [int]$CanvasHeight,
        [string]$BgHex,
        [string]$BorderHex,
        [int]$OuterPadding,
        [int]$PanelGap,
        [double]$ScaleCap,
        [int]$PanelCornerRadius,
        [bool]$UseFlatBackground
    )

    if ($null -eq $Inputs -or $Inputs.Count -eq 0) {
        throw "No input screenshots specified for '$Output'."
    }

    foreach ($p in $Inputs) {
        if (-not (Test-Path -LiteralPath $p -PathType Leaf)) {
            throw "Input screenshot not found: $p"
        }
    }

    $outDir = Split-Path -Path $Output -Parent
    if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
        New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    }

    $bgColor = ConvertFrom-HexColor -Hex $BgHex
    $borderColorObj = ConvertFrom-HexColor -Hex $BorderHex

    $loadedImages = New-Object System.Collections.Generic.List[System.Drawing.Image]
    $canvas = $null
    $gfx = $null

    try {
        foreach ($p in $Inputs) {
            # Load via memory stream so source files are never locked on disk.
            $bytes = [System.IO.File]::ReadAllBytes($p)
            $ms = New-Object System.IO.MemoryStream(, $bytes)
            try {
                $img = [System.Drawing.Image]::FromStream($ms)
                $copy = New-Object System.Drawing.Bitmap($img)
                $img.Dispose()
                $loadedImages.Add($copy)
            } finally {
                $ms.Dispose()
            }
        }

        # Format24bppRgb guarantees a 24-bit RGB PNG with no alpha channel (Chrome Web Store requirement).
        $canvas = New-Object System.Drawing.Bitmap(
            $CanvasWidth,
            $CanvasHeight,
            [System.Drawing.Imaging.PixelFormat]::Format24bppRgb
        )
        $canvas.SetResolution(96, 96)

        $gfx = [System.Drawing.Graphics]::FromImage($canvas)
        $gfx.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
        $gfx.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $gfx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $gfx.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $gfx.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $gfx.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

        # 1. Background matte
        $fullRect = New-Object System.Drawing.Rectangle(0, 0, $CanvasWidth, $CanvasHeight)
        if ($UseFlatBackground) {
            $bgBrush = New-Object System.Drawing.SolidBrush($bgColor)
            try {
                $gfx.FillRectangle($bgBrush, $fullRect)
            } finally {
                $bgBrush.Dispose()
            }
        } else {
            $topColor = Adjust-Brightness -Color $bgColor -Delta 7
            $bottomColor = Adjust-Brightness -Color $bgColor -Delta -4
            $gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                $fullRect,
                $topColor,
                $bottomColor,
                [System.Drawing.Drawing2D.LinearGradientMode]::Vertical
            )
            try {
                $gfx.FillRectangle($gradBrush, $fullRect)
            } finally {
                $gradBrush.Dispose()
            }
        }

        # 2. Optional top header (title and/or subtitle)
        $hasTitle = -not [string]::IsNullOrWhiteSpace($SlideTitle)
        $hasSubtitle = -not [string]::IsNullOrWhiteSpace($SlideSubtitle)
        $contentTop = $OuterPadding

        if ($hasTitle -or $hasSubtitle) {
            $titleFontSize = [Math]::Max(18, [Math]::Round($CanvasHeight * 0.036))
            $subFontSize = [Math]::Max(12, [Math]::Round($CanvasHeight * 0.020))

            $headerY = [Math]::Max(24, [int][Math]::Round($OuterPadding * 0.65))
            $headerWidth = $CanvasWidth - (2 * $OuterPadding)

            $stringFormat = New-Object System.Drawing.StringFormat
            $stringFormat.Alignment = [System.Drawing.StringAlignment]::Center
            $stringFormat.LineAlignment = [System.Drawing.StringAlignment]::Near
            $stringFormat.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter

            try {
                if ($hasTitle) {
                    $titleFont = New-Object System.Drawing.Font(
                        'Segoe UI',
                        [float]$titleFontSize,
                        [System.Drawing.FontStyle]::Bold,
                        [System.Drawing.GraphicsUnit]::Pixel
                    )
                    $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 238, 242, 246))
                    try {
                        $titleSize = $gfx.MeasureString($SlideTitle, $titleFont, [int]$headerWidth, $stringFormat)
                        $titleHeight = [float]([Math]::Ceiling($titleSize.Height) + 4)
                        $titleRect = [System.Drawing.RectangleF]::new([float]$OuterPadding, [float]$headerY, [float]$headerWidth, $titleHeight)
                        $gfx.DrawString($SlideTitle, $titleFont, $titleBrush, $titleRect, $stringFormat)
                        $headerY += [int][Math]::Ceiling($titleSize.Height) + 6
                    } finally {
                        $titleFont.Dispose()
                        $titleBrush.Dispose()
                    }
                }

                if ($hasSubtitle) {
                    $subFont = New-Object System.Drawing.Font(
                        'Segoe UI',
                        [float]$subFontSize,
                        [System.Drawing.FontStyle]::Regular,
                        [System.Drawing.GraphicsUnit]::Pixel
                    )
                    $subBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 160, 171, 184))
                    try {
                        $subSize = $gfx.MeasureString($SlideSubtitle, $subFont, [int]$headerWidth, $stringFormat)
                        $subHeight = [float]([Math]::Ceiling($subSize.Height) + 4)
                        $subRect = [System.Drawing.RectangleF]::new([float]$OuterPadding, [float]$headerY, [float]$headerWidth, $subHeight)
                        $gfx.DrawString($SlideSubtitle, $subFont, $subBrush, $subRect, $stringFormat)
                        $headerY += [int][Math]::Ceiling($subSize.Height) + 4
                    } finally {
                        $subFont.Dispose()
                        $subBrush.Dispose()
                    }
                }
            } finally {
                $stringFormat.Dispose()
            }

            $contentTop = $headerY + [Math]::Max(18, [int][Math]::Round($OuterPadding * 0.45))
        }

        # 3. Compute side-by-side scaling preserving aspect ratio for all panels
        $availWidth = $CanvasWidth - (2 * $OuterPadding)
        $availHeight = $CanvasHeight - $contentTop - $OuterPadding
        if ($availWidth -le 40 -or $availHeight -le 40) {
            throw "Available content area (${availWidth}x${availHeight}) is too small for '$Output'. Reduce padding or header text."
        }

        $panelCount = $loadedImages.Count
        $totalGap = $PanelGap * ($panelCount - 1)
        $usableWidth = $availWidth - $totalGap
        if ($usableWidth -le 40) {
            throw "Too many panels ($panelCount) or gap ($PanelGap) too wide for canvas width $CanvasWidth."
        }

        $sumNaturalWidth = 0.0
        $maxNaturalHeight = 0.0
        foreach ($img in $loadedImages) {
            $sumNaturalWidth += $img.Width
            if ($img.Height -gt $maxNaturalHeight) {
                $maxNaturalHeight = $img.Height
            }
        }

        # Uniform scale factor so multi-panel screenshots share one consistent UI scale.
        $scaleByWidth = $usableWidth / $sumNaturalWidth
        $scaleByHeight = $availHeight / $maxNaturalHeight
        $scale = [Math]::Min($ScaleCap, [Math]::Min($scaleByWidth, $scaleByHeight))

        $panelDims = @()
        $totalRenderedWidth = 0
        foreach ($img in $loadedImages) {
            $w = [Math]::Max(1, [int][Math]::Round($img.Width * $scale))
            $h = [Math]::Max(1, [int][Math]::Round($img.Height * $scale))
            $panelDims += [PSCustomObject]@{ Image = $img; Width = $w; Height = $h }
            $totalRenderedWidth += $w
        }
        $totalRenderedWidth += $totalGap

        # 4. Draw drop shadow, crisp image, and 1px border for each panel
        $cursorX = [int][Math]::Round(($CanvasWidth - $totalRenderedWidth) / 2.0)

        $imgAttrs = New-Object System.Drawing.Imaging.ImageAttributes
        $imgAttrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
        $borderPen = New-Object System.Drawing.Pen($borderColorObj, 1.0)

        try {
            foreach ($panel in $panelDims) {
                $x = $cursorX
                $y = $contentTop + [int][Math]::Round(($availHeight - $panel.Height) / 2.0)

                # Soft layered drop shadow (drawn behind card before image)
                foreach ($layer in @(
                    @{ Expand = 10; OffsetY = 8; Alpha = 24 },
                    @{ Expand = 6;  OffsetY = 5; Alpha = 36 },
                    @{ Expand = 2;  OffsetY = 2; Alpha = 48 }
                )) {
                    $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($layer.Alpha, 0, 0, 0))
                    $shadowPath = $null
                    try {
                        $sx = $x - $layer.Expand
                        $sy = $y - $layer.Expand + $layer.OffsetY
                        $sw = $panel.Width + (2 * $layer.Expand)
                        $sh = $panel.Height + (2 * $layer.Expand)
                        if ($PanelCornerRadius -gt 0) {
                            $shadowPath = New-RoundedRectPath -X $sx -Y $sy -Width $sw -Height $sh -Radius ($PanelCornerRadius + $layer.Expand)
                            $gfx.FillPath($shadowBrush, $shadowPath)
                        } else {
                            $gfx.FillRectangle($shadowBrush, $sx, $sy, $sw, $sh)
                        }
                    } finally {
                        if ($null -ne $shadowPath) { $shadowPath.Dispose() }
                        $shadowBrush.Dispose()
                    }
                }

                # Draw screenshot with TileFlipXY to eliminate dark edge-interpolation fringes
                $destRect = [System.Drawing.Rectangle]::new($x, $y, $panel.Width, $panel.Height)
                if ($PanelCornerRadius -gt 0) {
                    $clipPath = New-RoundedRectPath -X $x -Y $y -Width $panel.Width -Height $panel.Height -Radius $PanelCornerRadius
                    $borderPath = New-RoundedRectPath -X $x -Y $y -Width ($panel.Width - 1) -Height ($panel.Height - 1) -Radius $PanelCornerRadius
                    $savedState = $gfx.Save()
                    try {
                        $gfx.SetClip($clipPath)
                        $gfx.DrawImage(
                            $panel.Image,
                            $destRect,
                            0,
                            0,
                            $panel.Image.Width,
                            $panel.Image.Height,
                            [System.Drawing.GraphicsUnit]::Pixel,
                            $imgAttrs
                        )
                    } finally {
                        $gfx.Restore($savedState)
                    }
                    try {
                        $gfx.DrawPath($borderPen, $borderPath)
                    } finally {
                        $clipPath.Dispose()
                        $borderPath.Dispose()
                    }
                } else {
                    $gfx.DrawImage(
                        $panel.Image,
                        $destRect,
                        0,
                        0,
                        $panel.Image.Width,
                        $panel.Image.Height,
                        [System.Drawing.GraphicsUnit]::Pixel,
                        $imgAttrs
                    )
                    # Crisp 1px card border matching BB-Plus --bordercolor
                    $gfx.DrawRectangle($borderPen, $x, $y, $panel.Width - 1, $panel.Height - 1)
                }

                $cursorX += $panel.Width + $PanelGap
            }
        } finally {
            $imgAttrs.Dispose()
            $borderPen.Dispose()
        }

        $canvas.Save($Output, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        if ($null -ne $gfx) { $gfx.Dispose() }
        if ($null -ne $canvas) { $canvas.Dispose() }
        foreach ($img in $loadedImages) {
            if ($null -ne $img) { $img.Dispose() }
        }
    }

    # Verify saved file dimensions and 24-bit RGB pixel format
    $verifyBytes = [System.IO.File]::ReadAllBytes($Output)
    $verifyMs = New-Object System.IO.MemoryStream(, $verifyBytes)
    $verifyImg = $null
    try {
        $verifyImg = [System.Drawing.Image]::FromStream($verifyMs)
        if ($verifyImg.Width -ne $CanvasWidth -or $verifyImg.Height -ne $CanvasHeight) {
            throw "Output dimension mismatch for '$Output': expected ${CanvasWidth}x${CanvasHeight}, got $($verifyImg.Width)x$($verifyImg.Height)."
        }
        if ($verifyImg.PixelFormat -ne [System.Drawing.Imaging.PixelFormat]::Format24bppRgb) {
            throw "Output pixel format mismatch for '$Output': expected Format24bppRgb, got $($verifyImg.PixelFormat)."
        }
        return [PSCustomObject]@{
            Output      = $Output
            Dimensions  = "$($verifyImg.Width)x$($verifyImg.Height)"
            PixelFormat = $verifyImg.PixelFormat.ToString()
            SizeKB      = [Math]::Round($verifyBytes.Length / 1KB, 1)
            Scale       = [Math]::Round($scale, 3)
            Panels      = $panelCount
        }
    } finally {
        if ($null -ne $verifyImg) { $verifyImg.Dispose() }
        $verifyMs.Dispose()
    }
}

$results = @()

if ($PSCmdlet.ParameterSetName -eq 'Manifest') {
    $manifestFull = [System.IO.Path]::GetFullPath($Manifest)
    if (-not (Test-Path -LiteralPath $manifestFull -PathType Leaf)) {
        throw "Manifest file not found: $manifestFull"
    }

    $manifestDir = Split-Path -Path $manifestFull -Parent
    $config = Get-Content -LiteralPath $manifestFull -Raw -Encoding UTF8 | ConvertFrom-Json

    $defaults = Get-OptionalProperty -Object $config -Name 'defaults' -Default $null
    $defaultWidth = [int](Get-OptionalProperty -Object $defaults -Name 'width' -Default 1280)
    $defaultHeight = [int](Get-OptionalProperty -Object $defaults -Name 'height' -Default 800)
    $defaultBg = [string](Get-OptionalProperty -Object $defaults -Name 'background' -Default '#121318')
    $defaultBorder = [string](Get-OptionalProperty -Object $defaults -Name 'borderColor' -Default '#2d333a')
    $defaultPadding = [int](Get-OptionalProperty -Object $defaults -Name 'padding' -Default 48)
    $defaultGap = [int](Get-OptionalProperty -Object $defaults -Name 'gap' -Default 28)
    $defaultMaxScale = [double](Get-OptionalProperty -Object $defaults -Name 'maxScale' -Default 1.0)
    $defaultCornerRadius = [int](Get-OptionalProperty -Object $defaults -Name 'cornerRadius' -Default 0)
    $defaultFlat = [bool](Get-OptionalProperty -Object $defaults -Name 'flatBackground' -Default $false)
    $defaultOutDir = [string](Get-OptionalProperty -Object $defaults -Name 'outputDir' -Default 'framed')

    $slides = Get-OptionalProperty -Object $config -Name 'slides' -Default @()
    if ($slides.Count -eq 0) {
        throw "Manifest '$manifestFull' contains no slides."
    }

    foreach ($slide in $slides) {
        $rawInputs = @($slide.inputs)
        $resolvedInputs = @()
        foreach ($inPath in $rawInputs) {
            $resolvedInputs += Resolve-RelativePath -BaseDir $manifestDir -PathValue ([string]$inPath)
        }

        $outSpec = [string]$slide.output
        if ([string]::IsNullOrWhiteSpace($outSpec)) {
            throw "Every slide entry in '$manifestFull' must specify an 'output' filename."
        }
        if ([System.IO.Path]::IsPathRooted($outSpec)) {
            $resolvedOut = $outSpec
        } else {
            $baseOutDir = Resolve-RelativePath -BaseDir $manifestDir -PathValue $defaultOutDir
            $resolvedOut = Resolve-RelativePath -BaseDir $baseOutDir -PathValue $outSpec
        }

        $results += Render-FramedSlide `
            -Inputs $resolvedInputs `
            -Output $resolvedOut `
            -SlideTitle ([string](Get-OptionalProperty -Object $slide -Name 'title' -Default '')) `
            -SlideSubtitle ([string](Get-OptionalProperty -Object $slide -Name 'subtitle' -Default '')) `
            -CanvasWidth ([int](Get-OptionalProperty -Object $slide -Name 'width' -Default $defaultWidth)) `
            -CanvasHeight ([int](Get-OptionalProperty -Object $slide -Name 'height' -Default $defaultHeight)) `
            -BgHex ([string](Get-OptionalProperty -Object $slide -Name 'background' -Default $defaultBg)) `
            -BorderHex ([string](Get-OptionalProperty -Object $slide -Name 'borderColor' -Default $defaultBorder)) `
            -OuterPadding ([int](Get-OptionalProperty -Object $slide -Name 'padding' -Default $defaultPadding)) `
            -PanelGap ([int](Get-OptionalProperty -Object $slide -Name 'gap' -Default $defaultGap)) `
            -ScaleCap ([double](Get-OptionalProperty -Object $slide -Name 'maxScale' -Default $defaultMaxScale)) `
            -PanelCornerRadius ([int](Get-OptionalProperty -Object $slide -Name 'cornerRadius' -Default $defaultCornerRadius)) `
            -UseFlatBackground ([bool](Get-OptionalProperty -Object $slide -Name 'flatBackground' -Default $defaultFlat))
    }
} else {
    $resolvedInputs = @()
    foreach ($entry in $InputPaths) {
        if (-not (Test-Path -LiteralPath $entry -PathType Leaf) -and ($entry -match '[;,]')) {
            foreach ($part in ($entry -split '[;,]')) {
                $trimmed = $part.Trim()
                if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
                    $resolvedInputs += [System.IO.Path]::GetFullPath($trimmed)
                }
            }
        } else {
            $resolvedInputs += [System.IO.Path]::GetFullPath($entry)
        }
    }
    $resolvedOut = [System.IO.Path]::GetFullPath($OutputPath)

    $results += Render-FramedSlide `
        -Inputs $resolvedInputs `
        -Output $resolvedOut `
        -SlideTitle $Title `
        -SlideSubtitle $Subtitle `
        -CanvasWidth $Width `
        -CanvasHeight $Height `
        -BgHex $Background `
        -BorderHex $BorderColor `
        -OuterPadding $Padding `
        -PanelGap $Gap `
        -ScaleCap $MaxScale `
        -PanelCornerRadius $CornerRadius `
        -UseFlatBackground ([bool]$FlatBackground)
}

$results | Format-Table -AutoSize
