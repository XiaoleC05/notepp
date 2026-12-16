import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const svg = path.join(root, 'resources', 'icon.svg');
fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
await sharp(svg).resize(512, 512).png().toFile(path.join(root, 'resources', 'icon.png'));
await sharp(svg).resize(256, 256).png().toFile(path.join(root, 'resources', 'icon-256.png'));
await sharp(svg).resize(64, 64).png().toFile(path.join(root, 'resources', 'tray.png'));
await sharp(svg).resize(32, 32).png().toFile(path.join(root, 'resources', 'tray-32.png'));
console.log('icons generated');
