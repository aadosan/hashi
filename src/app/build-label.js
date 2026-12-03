/**
 * Which build this is, for the top bar.
 *
 * Version: Semantic Versioning 2.0.0 (semver.org), MAJOR.MINOR.PATCH from
 * package.json; the commit is build metadata after "+" (semver §10), e.g.
 * 1.0.0+f4798d4. The environment is not part of the version; it follows the
 * Netlify deploy contexts (docs.netlify.com, "Deploy contexts"): production,
 * branch-deploy (our staging branch), deploy-preview, and dev / local builds.
 */

/** @typedef {'production' | 'staging' | 'preview' | 'development'} BuildEnv */

/**
 * @param {string} context  Netlify CONTEXT at build time ('dev' locally)
 * @returns {BuildEnv}
 */
export function buildEnv(context) {
  if (context === 'production') return 'production';
  if (context === 'branch-deploy') return 'staging';
  if (context === 'deploy-preview') return 'preview';
  return 'development';
}

/**
 * SemVer with the commit as build metadata.
 * @param {string} version  MAJOR.MINOR.PATCH
 * @param {string} commit   short commit, may be empty
 */
export function fullVersion(version, commit) {
  return commit ? `${version}+${commit}` : version;
}
