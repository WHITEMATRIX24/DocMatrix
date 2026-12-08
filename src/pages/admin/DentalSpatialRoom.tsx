import React from 'react';

export function DentalSpatialRoom({ theme = 'light' }: { theme?: 'light' | 'dark' }) {
  return <div id="room" className={`pa-room${theme === 'dark' ? ' pa-theme-dark' : ''}`} aria-hidden="true" />;
}
