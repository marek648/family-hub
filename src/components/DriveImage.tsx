import React, { useEffect, useState } from 'react';
import { fetchDriveImageUrl } from '../services/driveService';

interface DriveImageProps {
  fileId?: string;
  alt: string;
  fallbackEmoji?: string;
  className?: string;
  driveConnected: boolean;
}

export const DriveImage: React.FC<DriveImageProps> = ({
  fileId,
  alt,
  fallbackEmoji = '📷',
  className = '',
  driveConnected,
}) => {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!fileId || !driveConnected) {
      setSrc(null);
      return;
    }
    let active = true;
    setFailed(false);
    fetchDriveImageUrl(fileId)
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [fileId, driveConnected]);

  if (!fileId || !driveConnected || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-gradient-to-br from-stone-100 to-stone-200/70 text-4xl ${className}`}
        aria-label={alt}
      >
        <span>{fallbackEmoji}</span>
      </div>
    );
  }

  if (!src) {
    return <div className={`animate-pulse bg-stone-200/80 ${className}`} aria-label={alt} />;
  }

  return <img src={src} alt={alt} className={`object-cover ${className}`} loading="lazy" />;
};
