import QRCode from 'qrcode';
import { useMemo } from 'react';

interface QrCodeSvgProps {
  value: string;
  size?: number;
}

export function QrCodeSvg({ value, size = 220 }: QrCodeSvgProps) {
  const { moduleCount, pathData } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const segments: string[] = [];

    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.modules.get(row, col)) {
          segments.push(`M${col},${row}h1v1h-1z`);
        }
      }
    }

    return {
      moduleCount: count,
      pathData: segments.join(''),
    };
  }, [value]);

  const quietZone = 2;
  const viewBoxSize = moduleCount + quietZone * 2;

  return (
    <svg
      data-testid="qr-svg"
      role="img"
      aria-label="Pairing QR Code"
      width={size}
      height={size}
      viewBox={`-${quietZone} -${quietZone} ${viewBoxSize} ${viewBoxSize}`}
      shapeRendering="crispEdges"
      className="qr-svg"
    >
      <title>Pairing QR Code</title>
      <rect x={-quietZone} y={-quietZone} width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
      <path d={pathData} fill="#111827" />
    </svg>
  );
}
