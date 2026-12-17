import { CarDefSchema } from '@smashhole/shared';
import json from './testdata/placeholder-car.json' with { type: 'json' };

/** The box-built placeholder car, for headless tests. It is not in the game's garage. */
export const placeholderCar = CarDefSchema.parse(json);
