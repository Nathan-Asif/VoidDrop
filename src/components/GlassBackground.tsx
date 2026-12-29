import { useState } from 'react';

interface GlassBackgroundProps {
  isDark: boolean;
}

const DARK_BACKDROP = '/src/assets/images/void_drop_purple_dark_1798579921197.jpg';
const LIGHT_BACKDROP = '/src/assets/images/void_drop_purple_light_1798579922134.jpg';

export function GlassBackground({ isDark }: GlassBackgroundProps) {
  const [darkFailed, setDarkFailed] = useState(false);
  const [lightFailed, setLightFailed] = useState(false);

  return (
    <div
      className="fixed inset-0 -z-10 overflow-hidden pointer-events-none select-none"
      aria-hidden="true"
    >
      {/* Rich glossy dark purple gradient base */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          isDark ? 'opacity-100' : 'opacity-0'
        } bg-[radial-gradient(circle_at_18%_12%,rgba(139,92,246,0.34),transparent_44%),radial-gradient(circle_at_84%_20%,rgba(168,85,247,0.24),transparent_48%),radial-gradient(circle_at_55%_92%,rgba(88,28,135,0.42),transparent_58%),linear-gradient(145deg,#0B0418_0%,#170830_50%,#0C041A_100%)]`}
      />

      {/* Glossy soft lavender pearl base for light mode */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          isDark ? 'opacity-0' : 'opacity-100'
        } bg-[radial-gradient(circle_at_18%_15%,rgba(167,139,250,0.26),transparent_48%),radial-gradient(circle_at_86%_82%,rgba(196,181,253,0.32),transparent_52%),linear-gradient(145deg,#FAF8FF_0%,#EFE9FE_55%,#F7F3FF_100%)]`}
      />

      {/* Generated glossy purple crystal glass photography */}
      {!darkFailed && (
        <img
          src={DARK_BACKDROP}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setDarkFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700 ${
            isDark ? 'opacity-58 scale-[1.02]' : 'opacity-0 scale-100'
          }`}
        />
      )}

      {!lightFailed && (
        <img
          src={LIGHT_BACKDROP}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setLightFailed(true)}
          className={`absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-700 ${
            isDark ? 'opacity-0 scale-100' : 'opacity-58 scale-[1.02]'
          }`}
        />
      )}

      {/* Contrast scrim keeping big white comic headings crystal-clear */}
      <div
        className={`absolute inset-0 transition-colors duration-500 ${
          isDark
            ? 'bg-gradient-to-b from-[#0C041B]/62 via-[#110627]/46 to-[#090314]/82'
            : 'bg-gradient-to-b from-[#F7F3FF]/62 via-[#F6F3FF]/45 to-[#EDE7FD]/76'
        }`}
      />
    </div>
  );
}
