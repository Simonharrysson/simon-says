// Renders SVGs to PNGs with macOS's own SVG support (NSImage), so the app icon needs no npm
// dependency. Used by make-app-icon.mjs. Arguments come in threes: <svg> <size in px> <out.png>.
//   swift scripts/render-svg.swift resources/icon.svg 1024 /tmp/icon.png
import AppKit

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 3, args.count % 3 == 0 else {
  FileHandle.standardError.write("usage: render-svg.swift <svg> <px> <out.png> [...]\n".data(using: .utf8)!)
  exit(2)
}
for i in stride(from: 0, to: args.count, by: 3) {
  guard let image = NSImage(contentsOf: URL(fileURLWithPath: args[i])), let px = Int(args[i + 1]) else {
    FileHandle.standardError.write("cannot read \(args[i])\n".data(using: .utf8)!)
    exit(1)
  }
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  image.draw(in: NSRect(x: 0, y: 0, width: px, height: px))
  NSGraphicsContext.restoreGraphicsState()
  try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[i + 2]))
}
