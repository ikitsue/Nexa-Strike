const mapArtworkFiles = {
  ancient: 'ancient.png',
  boulder: 'boulder.png',
  cobblestone: 'cobblestone.png',
  'debris wingman': 'debris-wingman.png',
  'el dorado wingman': 'el-dorado-wingman.png',
  fachwerk: 'fachwerk.png',
  'inferno wingman': 'inferno-wingman.png',
  italy: 'italy.png',
  nuke: 'nuke.png',
  'nuke wingman': 'nuke-wingman.png',
  'overpass wingman': 'overpass-wingman.png',
  shelter: 'shelter.png',
  'vertigo wingman': 'vertigo-wingman.png',
  warden: 'warden.png',
};

const getMapArtworkPath = (fileName) => (
  `${import.meta.env.BASE_URL}images/${fileName}`
);

export const getMapArtworkImageUrl = (mapName) => {
  if (typeof mapName !== 'string') return null;

  const fileName = mapArtworkFiles[mapName.trim().toLowerCase()];
  return fileName ? getMapArtworkPath(fileName) : null;
};

export const getNukeLowerFloorImageUrl = () => (
  getMapArtworkPath('nuke_lower.png')
);
