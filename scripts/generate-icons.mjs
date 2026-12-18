import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const svg = path.join(root, 'resources', 'icon.svg');
const resources = path.join(root, 'resources');
fs.mkdirSync(resources, { recursive: true });

await sharp(svg).resize(512, 512).png().toFile(path.join(resources, 'icon.png'));
await sharp(svg).resize(256, 256).png().toFile(path.join(resources, 'icon-256.png'));
await sharp(svg).resize(64, 64).png().toFile(path.join(resources, 'tray.png'));
await sharp(svg).resize(32, 32).png().toFile(path.join(resources, 'tray-32.png'));

// Windows icon container: PNG-compressed entries at the common shell sizes.
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const images = await Promise.all(
  icoSizes.map(async (size) => ({ size, png: await sharp(svg).resize(size, size).png().toBuffer() })),
);
const headerBytes = 6 + images.length * 16;
const header = Buffer.alloc(headerBytes);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = headerBytes;
images.forEach(({ size, png }, index) => {
  const entry = 6 + index * 16;
  header.writeUInt8(size === 256 ? 0 : size, entry);
  header.writeUInt8(size === 256 ? 0 : size, entry + 1);
  header.writeUInt8(0, entry + 2);
  header.writeUInt8(0, entry + 3);
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(png.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += png.length;
});
fs.writeFileSync(path.join(resources, 'icon.ico'), Buffer.concat([header, ...images.map((image) => image.png)]));
console.log('icons generated');
