import flashImage from './images/utility-defaults/utility-flash-default.png';
import grenadeImage from './images/utility-defaults/utility-grenade-default.png';
import molotovImage from './images/utility-defaults/utility-molotov-default.png';
import smokeImage from './images/utility-defaults/utility-smoke-default.png';

const utilityPlaceholderImages = Object.freeze({
  flash: flashImage,
  grenade: grenadeImage,
  molotov: molotovImage,
  smoke: smokeImage,
});

export const getUtilityPlaceholderImage = (utilityType) => (
  typeof utilityType === 'string'
    ? utilityPlaceholderImages[utilityType.toLowerCase()] || null
    : null
);
