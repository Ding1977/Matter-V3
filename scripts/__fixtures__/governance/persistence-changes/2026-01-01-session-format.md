# Session format change

## Change

The session header now records a `formatVersion` field.

## Migration

Existing sessions remain readable; new writers add the field automatically.
