import { test } from '@playwright/test';
import { prepCar, type CarRecipe } from './carprep.ts';

// Builds the six shipped cars by running each source model through the real Car Prep page and publishing it into
// content/cars. Not part of the normal e2e run: `pnpm cars:build` (sets CARS_DIR=content/cars).
const CARS: CarRecipe[] = [
  { source: 'shitbox', id: 'shitbox', name: '1997 Shitbox Deluxe', blurb: 'Previous owner: unknown. Smell: also unknown.', rating: 'crude', length: 3.9, preset: 'Shitbox', color: '#8c7a40' },
  { source: 'sedan', id: 'sedan', name: 'Family Sedan', blurb: 'Two kids, one dog, zero dignity left.', rating: 'mild', length: 4.7, preset: 'Sedan', color: '#2e5299' },
  { source: 'muscle', id: 'muscle', name: 'Mullet 454', blurb: 'Business up front, insurance claim out back.', rating: 'crude', length: 4.9, preset: 'Muscle', color: '#c0140f' },
  { source: 'pickup', id: 'pickup', name: 'Dually Dumbass', blurb: 'Bed full of empties and bad decisions.', rating: 'crude', length: 5.4, preset: 'Truck', mass: 2100, topSpeed: 165, color: '#3a6b3a' },
  { source: 'garbage-truck', id: 'garbage-truck', name: 'Garbage Truck', blurb: 'Smells like Tuesday. Hits like Monday.', rating: 'filthy', length: 8.4, preset: 'Truck', mass: 6500, toughness: 2.5, hulls: 6, retag: [['bumper_F2', 'hood']], color: '#d9b31a' },
  { source: 'hearse', id: 'hearse', name: 'The Last Ride', blurb: 'Comes with a passenger. He doesn\'t mind the crashes.', rating: 'filthy', length: 5.8, preset: 'Sedan', mass: 2100, color: '#141414' },
];

for (const car of CARS) test(`prep ${car.id}`, async ({ page }) => { await prepCar(page, car); });
