// Runtime validation against the JSON Schemas. Kept out of the main entry so the
// browser bundle does not carry the validator.
import { Ajv, type ValidateFunction } from 'ajv';
import clientSchema from '../schemas/client-message.schema.json' with { type: 'json' };
import groundClassesSchema from '../schemas/ground-classes.schema.json' with { type: 'json' };
import regionDefSchema from '../schemas/region-def.schema.json' with { type: 'json' };
import regionIndexSchema from '../schemas/region-index.schema.json' with { type: 'json' };
import serverSchema from '../schemas/server-message.schema.json' with { type: 'json' };
import type { GroundClasses } from './generated/ground-classes';
import type { RegionDef } from './generated/region-def';
import type { RegionIndex } from './generated/region-index';
import objectSchema from '../schemas/object.schema.json' with { type: 'json' };
import speciesSchema from '../schemas/species.schema.json' with { type: 'json' };
import vehicleSchema from '../schemas/vehicle.schema.json' with { type: 'json' };
import seasonsSchema from '../schemas/seasons.schema.json' with { type: 'json' };
import vegetationRulesSchema from '../schemas/vegetation-rules.schema.json' with { type: 'json' };
import roadsideSchema from '../schemas/roadside.schema.json' with { type: 'json' };
import type { Roadside } from './generated/roadside';
import type { SeasonCalendar } from './generated/seasons';
import type { ObjectDef } from './generated/object';
import type { Species } from './generated/species';
import type { VegetationRules } from './generated/vegetation-rules';
import type { VehicleDef } from './generated/vehicle';
import type { ClientMessage, ServerMessage } from './protocol';

const ajv = new Ajv({ allErrors: false });

export const isClientMessage = ajv.compile(clientSchema) as ValidateFunction<ClientMessage>;
// The server's messages refer to the client's for the vehicle snapshot they pass on.
ajv.addSchema(clientSchema, 'client-message.schema.json');
export const isServerMessage = ajv.compile(serverSchema) as ValidateFunction<ServerMessage>;
export const isRegionDef = ajv.compile(regionDefSchema) as ValidateFunction<RegionDef>;
export const isRegionIndex = ajv.compile(regionIndexSchema) as ValidateFunction<RegionIndex>;
export const isGroundClasses = ajv.compile(groundClassesSchema) as ValidateFunction<GroundClasses>;
export const isSpecies = ajv.compile(speciesSchema) as ValidateFunction<Species>;
export const isObjectDef = ajv.compile(objectSchema) as ValidateFunction<ObjectDef>;
export const isVegetationRules = ajv.compile(vegetationRulesSchema) as ValidateFunction<VegetationRules>;
export const isVehicleDef = ajv.compile(vehicleSchema) as ValidateFunction<VehicleDef>;
export const isSeasonCalendar = ajv.compile(seasonsSchema) as ValidateFunction<SeasonCalendar>;
export const isRoadside = ajv.compile(roadsideSchema) as ValidateFunction<Roadside>;
