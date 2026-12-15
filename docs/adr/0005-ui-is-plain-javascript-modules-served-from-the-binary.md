# The UI is plain JavaScript modules, served from the backend's binary

The UI is HTML, CSS and plain ES modules that the browser runs as they are written: no framework, no bundler, no build step and no runtime dependency, with types written as JSDoc and checked by `tsc --checkJs`. The backend embeds `ui/` in its binary and serves it at `/`, beside `/api` and from the same origin (ADR 0001), so the site still ships as one program in one Nix package. The site has about fourteen pages and one hand-made look, which components would not simplify. The design prototype did every page this way. The whole toolchain (`tsc`, Biome, Playwright and its browsers) comes from nixpkgs, so neither the build nor the site needs npm.

## Considered Options

- TypeScript with Vite and a framework (Preact, Svelte): rejected. It adds a build step and npm dependencies with their hashes to the Nix package, for a UI whose look is drawn by hand anyway.
- Rust compiled to WASM (Leptos): rejected. It would be one language with the backend, but needs a WASM build, ships a larger download, and does its DOM work (the masonry Grid, scroll position) through bindings.
- HTML rendered by the backend: rejected. The backend stays a JSON API that any UI can use.

## Consequences

File names carry no content hash, so the UI's files are revalidated by ETag instead of being cached forever. Adding a build step later means adding it to the Nix package.
