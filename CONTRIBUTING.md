# Contributing to Mosaic

There are two ways to contribute, and they go to different places.

## Data

Facts, tables and columns go through Mosaic itself, not this repository. Make an account on the site, get a vouch from someone already vouched, and make edits on the site or with the `mosaic` command line (`curl -fsSL https://mosaic.sunlitfutures.com/install | sh`). An edit whose checks pass goes in at once; one whose checks fail is refused with the reasons.

## Code

1. Fork the repository and make a branch.
2. Keep each pull request to one change, with tests (`npm test`) passing.
3. Open a pull request against `main` and say what it changes and why.

`main` takes changes only through reviewed pull requests, and it cannot be force-pushed or deleted. Whatever lands on `main` goes live.

Code is licensed under Apache 2.0 (see LICENSE); by contributing code you agree to license it the same way. Data in Mosaic is released under CC0 (see DATA-LICENSE).
