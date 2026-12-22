# The fixtures of the price sources

All the values are synthetic. The files have the form that the public documentation of each provider gives.

- `rates.json` has the form of `https://api.frankfurter.dev/v2/rates`. The US dollar loses value against the euro in the last two days.
- `vix.csv` has the form of `VIX_History.csv` of Cboe. The index rises to 46 in the last days.
- `retail.json` and `spot.json` have the form of the API of EIA (`/v2/petroleum/pri/gnd/data/` and `/v2/petroleum/pri/spt/data/`). Gasoline rises in one district, and one crude oil falls.
