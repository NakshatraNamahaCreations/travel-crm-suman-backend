import { Destination, cleanDestinationBody } from '../models/Destination.js';
import { QuerySource } from '../models/QuerySource.js';
import { Tag } from '../models/Tag.js';
import { InclusionExclusion } from '../models/InclusionExclusion.js';
import { crudFactory } from '../utils/crudFactory.js';
import { makeCrudRouter } from './_crudRouter.js';

// Sales reps may create destinations and query sources on the fly from the query form.
const openWrite = { perm: 'masterdata', createAlso: ['trips.create'] };

export const destinationRoutes = makeCrudRouter(
  crudFactory(Destination, { searchFields: ['name', 'country', 'region'], filterFields: ['region'], sort: 'name', beforeWrite: (body) => cleanDestinationBody(body) }),
  { perm: 'masterdata', createAlso: ['trips.create', 'hotels.create', 'transport.create', 'activities.create'] }
);

export const querySourceRoutes = makeCrudRouter(crudFactory(QuerySource), openWrite);

// Tags are the one piece of master data that only an admin may add to.
//
// Everyone still reads them, because every agent has to be able to tag a trip. It is minting
// a NEW tag that is restricted: a tag list is a reporting dimension, and when anyone may add
// to it on the fly it fills up with "honeymoon", "Honeymoon " and "hony moon" inside a month,
// after which no filter over it means anything.
//
// Role-based rather than a permission key, because that is how it was asked for and because
// a key would be one more thing to remember to switch off for every new sales account.
export const tagRoutes = makeCrudRouter(
  crudFactory(Tag, { beforeWrite: (body) => ({ ...body, name: String(body.name).toLowerCase().trim() }) }),
  { writeRoles: ['admin'] }
);

export const inclusionExclusionRoutes = makeCrudRouter(
  crudFactory(InclusionExclusion, { searchFields: ['text'], filterFields: ['type'], sort: '-type order createdAt' }),
  { perm: 'masterdata' }
);
