// Webovú ikonu (SVG alebo PNG na celý štvorec) oreže do tvaru ikony macOS: telo 824 px v ploche 1024 px.
// Použitie: swift make_icon.swift vstup vystup.png
import AppKit
let a = CommandLine.arguments
guard a.count > 2, let img = NSImage(contentsOfFile: a[1]) else { fatalError("usage: make_icon.swift input output.png") }
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 4,
                           hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSGraphicsContext.current!.imageInterpolation = .high
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185).addClip()
img.draw(in: body)
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
