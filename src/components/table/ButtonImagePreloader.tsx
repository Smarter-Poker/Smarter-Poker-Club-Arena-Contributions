import React from 'react';
import { publicStorageUrl } from '../../lib/storageUrl';

// Preloads all 14 button assets so toggling themes is instant with no FOUC
export function ButtonImagePreloader() {
  const icons = [
    'icon-addscreen',
    'icon-chat',
    'icon-hamburger',
    'icon-prevhand',
    'icon-rabbit',
    'icon-stats',
    'icon-timebank',
  ];

  return (
    <div style={{ display: 'none' }} aria-hidden="true">
      {icons.map((icon) => (
        <React.Fragment key={icon}>
          <link
            rel="preload"
            as="image"
            href={publicStorageUrl('assets', `buttons/black/${icon}.webp`)}
          />
          <link
            rel="preload"
            as="image"
            href={publicStorageUrl('assets', `buttons/blue/${icon}.webp`)}
          />
        </React.Fragment>
      ))}
    </div>
  );
}
