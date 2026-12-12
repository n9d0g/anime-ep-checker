// Renders the link-preview card and favicon.ico from public/icons/icon-512.png,
// the app icon's art. Run by hand (`pnpm icons`) after changing the art, and
// commit what it writes.
import { readFileSync, writeFileSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const icons = new URL('../public/icons/', import.meta.url)
const art = readFileSync(new URL('icon-512.png', icons)).toString('base64')
const image = (x: number, y: number, size: number) =>
  `<image x="${x}" y="${y}" width="${size}" height="${size}" href="data:image/png;base64,${art}" />`

function render(svg: string, width: number): Buffer {
  return new Resvg(svg, { fitTo: { mode: 'width', value: width } })
    .render()
    .asPng()
}

// The link-preview card: the art at its own size, centred on the app's
// theme colour. No text: Notion and the like show the title beside it.
const card = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <rect width="1200" height="630" fill="#111111" />
  ${image(344, 59, 512)}
</svg>`
writeFileSync(new URL('og.png', icons), render(card, 1200))

// favicon.ico holds PNGs: a 6-byte header, a 16-byte entry per image,
// then the images.
const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${image(0, 0, 512)}</svg>`
const sizes = [16, 32, 48]
const images = sizes.map((size) => render(square, size))
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
sizes.forEach((size, index) => {
  const entry = 6 + 16 * index
  header.writeUInt8(size, entry)
  header.writeUInt8(size, entry + 1)
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(images[index].length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += images[index].length
})
writeFileSync(
  new URL('../public/favicon.ico', import.meta.url),
  Buffer.concat([header, ...images])
)
