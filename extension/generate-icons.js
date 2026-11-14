// Generate simple PNG icons for the extension
// Uses canvas to create a simple "H" logo on a dark background

const sizes = [16, 32, 48, 64, 96, 128];

function createIcon(size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Background
    ctx.fillStyle = '#2c3e50';
    ctx.beginPath();
    ctx.roundRect(0, 0, size, size, size * 0.15);
    ctx.fill();

    // Letter H
    ctx.fillStyle = 'white';
    const strokeWidth = size * 0.15;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';

    const margin = size * 0.25;
    const x1 = margin;
    const x2 = size - margin;
    const y1 = margin;
    const y2 = size - margin;
    const yMid = size / 2;

    // Left vertical
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1, y2);
    ctx.stroke();

    // Right vertical
    ctx.beginPath();
    ctx.moveTo(x2, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Horizontal
    ctx.beginPath();
    ctx.moveTo(x1, yMid);
    ctx.lineTo(x2, yMid);
    ctx.stroke();

    return canvas.toDataURL('image/png');
}

// Generate all icons
for (const size of sizes) {
    const dataURL = createIcon(size);
    const link = document.createElement('a');
    link.href = dataURL;
    link.download = `icon${size}.png`;
    link.click();
}
