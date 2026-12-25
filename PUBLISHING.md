# Publishing

Releases are published by hand from the **Publish** workflow (`.github/workflows/publish.yml`). It runs only on `main`.

## One-time setup

1. **Repository visibility.** The store page loads its screenshots from this repository, so they show only while it is public. Its links to the source and issues need that too.
2. **VS Code Marketplace.** Create the publisher `fouzanshakil` at <https://marketplace.visualstudio.com/manage>. The ID must match `publisher` in `package.json` and cannot be changed later. Then open **Trusted Publishing** on the publisher page and create a policy:
   - Repository owner: `fouzanshakil`
   - Repository: `aicockpit`
   - Workflow: `publish.yml`
   - Environment: leave empty

   No token is needed. If the repository is private, the workflow has to run within 48 hours of creating the policy.
3. **Open VSX.** The namespace `fouzanshakil` is owned and verified. At <https://open-vsx.org/user-settings/trusted-publishers>, add a trusted publisher for it with GitHub Actions:
   - Owner: `fouzanshakil`
   - Repository: `aicockpit`
   - Workflow: `publish.yml`
   - Environment: leave empty

   No token is needed. The repository should have no `OVSX_PAT` secret.

## Each release

1. Update `version` in `package.json` and `package-lock.json`, and add the version to `CHANGELOG.md`.
2. Merge to `main` and wait for CI to pass.
3. Open **Actions > Publish > Run workflow**, choose the stores, and run it on `main`.

A version that has been published cannot be uploaded again. If one store fails, run the workflow again with only that store ticked.
