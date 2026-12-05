# Catalog release plane

The combined business image carries a release catalog under `/app/catalog`:

- `manifest.json` uses `format: "ai-pose-gallery.catalog"`, `version: 1`, a release identifier, and a list of allowed top-level roots.
- The current release packages `data`, `img`, and `skills` below that root.
- The business server exposes the manifest and read-only catalog files through `/api/catalog/manifest` and `/api/catalog/<relative-path>`.
- Catalog paths are relative POSIX paths, must belong to a manifest root, and are checked after symlink resolution so they cannot escape the catalog root.
- `catalog/manifest.json` currently identifies the source working tree. A published GHCR image is the immutable release boundary; use the image tag or commit SHA to identify the exact catalog payload.

`/data/business.sqlite` and `/data/assets` remain user persistence volumes. The legacy `seed:builtins` command remains an explicit manual operation and is not run during startup or image build.

The business catalog API and the ComfyUI gallery are separate data paths. Business clients use `/api/catalog/manifest` and `/api/catalog/<relative-path>`. The browser gallery currently loads `/comfy/pose_character_atlas/catalogue` and `/comfy/pose_character_atlas/image` from the separately managed ComfyUI custom node. Updating the application image does not replace ComfyUI gallery data.

This slice does not merge catalog metadata into a separate catalog database. Existing built-in and user repositories still read the business SQLite schema, so a future DB split must define stable catalog IDs, import/version reconciliation, and migration behavior before those repositories are changed. The static manifest/file plane is the safe boundary until that contract is approved.
