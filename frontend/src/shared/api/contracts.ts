import type { components } from './generated';

type Schemas = components['schemas'];

export type SkateparkCreate = Omit<Schemas['SkateparkCreate'], 'website_url'> & Partial<Pick<Schemas['SkateparkCreate'], 'website_url'>>;
export type Profile = Required<Schemas['Profile']>;
export type User = Omit<Schemas['User'], 'profile'> & { profile: Profile };
export type Skatepark = Schemas['Skatepark'];
export type UserPublic = Schemas['UserPublic'];
export type Friendship = Schemas['Friendship'];
export type FriendsResponse = Schemas['FriendsResponse'];
export type LocationShare = Schemas['LocationShare'];
export type UserUpdate = Schemas['ProfileUpdate'];
export type LogbookEntry = Schemas['LogbookEntry'];
export type CheckInData = Schemas['CheckInCreate'];
export type FreeRideCreate = Schemas['FreeRideCreate'];
export type FreeRideSummary = Required<Schemas['FreeRideSummary']>;
export type FreeRide = Required<Schemas['FreeRide']>;
export type FreeRidePage = Omit<Schemas['FreeRidePage'], 'items'> & { items: FreeRideSummary[] };
export interface ParkBounds { south: number; west: number; north: number; east: number; }
