import { QRCodeSVG } from 'qrcode.react';

interface QrCodeCardProps {
  shareUrl: string;
  code: string;
  isDark: boolean;
}

export function QrCodeCard({ shareUrl, code, isDark }: QrCodeCardProps) {
  return (
    <div className="glass-inset flex flex-col items-center justify-center rounded-2xl p-5 text-center">
      <div className="rounded-xl bg-white p-3 shadow-md">
        <QRCodeSVG
          value={shareUrl}
          size={140}
          level="M"
          bgColor="#FFFFFF"
          fgColor={isDark ? '#14052E' : '#2E1065'}
        />
      </div>
      <p className="mt-3 text-xs text-violet-950/75 dark:text-purple-100/75">
        Scan from any phone to join{' '}
        <span className="code-tabular font-bold text-[#1A0D2E] dark:text-white">{code}</span>
      </p>
    </div>
  );
}
