# Profile flag rename

## Change

The `--old` flag is now `--new`. Scripts that still pass `--old` fail at startup.

## Migration

1. Replace `--old` with `--new` in scripts and configuration.
2. Run `demo --new` and confirm it starts.
3. Remove the old flag from any wrapper.
