export type VersionPart = bigint | string;

export interface PubVersion {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  preRelease: VersionPart[];
  build: VersionPart[];
}

export interface EmptyConstraint {
  kind: 'empty';
}

export interface RangeConstraint {
  kind: 'range';
  min: PubVersion | null;
  max: PubVersion | null;
  includeMin: boolean;
  includeMax: boolean;
  hasPreReleaseBound: boolean;
}

export type PubConstraint = EmptyConstraint | RangeConstraint;
