<img src="assets/icon.svg" width="48" height="48" alt="">

# Skylens

**See how much weather forecasts agree before you trust any one of them.**

Many weather apps show a single forecast. Skylens puts forecasts from many weather services and models (its *sources*) side by side for the same place and hour, so you can see where they agree and where the outlook is uncertain.

**[Open Skylens →](https://undeadcommander.github.io/weather/)**

Free, no sign-up, nothing to install.

![Skylens in light mode comparing hourly temperature forecasts from five sources.](docs/dashboard-overview.jpg)

*Tomorrow's temperature from five sources: the three selected by default plus two added.*

## What you can do

- **Compare hour by hour:** View temperature, rain chance, wind, and sky conditions—plus snow when a source forecasts it—in local time for up to 16 days.
- **See where forecasts disagree:** Skylens highlights the biggest gap between sources (the **Greatest difference** card) for temperature, rain chance, and wind at any hour.
- **Choose what you compare:** Three sources are on by default. Add 30+ more, mark favorites, search any city, or use your device's location.
- **Make it yours:** Switch between `°F`/`mph` and `°C`/`km/h`, pick light or dark mode with a choice of color themes, and use it with a keyboard or screen reader.

![Skylens in dark mode showing the hourly conditions table across three sources.](docs/conditions-dark.jpg)

*Dark mode, comparing hourly sky conditions across the three default sources.*

## Forecast sources

Skylens compares three sources by default:

| Source | Area covered |
| --- | --- |
| [Open-Meteo](https://open-meteo.com/) | Worldwide, combines several models |
| [MET Norway](https://www.met.no/en) | Worldwide, from the Norwegian Meteorological Institute |
| [National Weather Service](https://www.weather.gov/) | United States and its territories |

You can add 30+ more in the app. Regional sources show *Outside coverage* outside their region, and a value a source doesn't publish appears as a dash (—).

## Privacy

The website has no accounts, no tracking, and no cookies. Your settings and the last place you looked up stay in your browser until you change them. If you use device location, Skylens rounds it to about 100 meters, uses it only to request forecasts from the weather services, and keeps a recent copy for up to 30 days so repeat visits load faster. It forgets that copy if you turn location access off.

## For developers

Requires Node.js 22 or newer.

```bash
npm install
npm run dev   # Build and serve on http://127.0.0.1:3000
npm test      # Run unit tests
```

## Credits

Forecast data comes from [Open-Meteo](https://open-meteo.com/), [MET Norway](https://www.met.no/en), the [National Weather Service](https://www.weather.gov/), and [Bright Sky](https://brightsky.dev/), which serves data from the [German Weather Service](https://www.dwd.de/EN/). Open-Meteo's free API is for non-commercial use. See the [Open-Meteo terms](https://open-meteo.com/en/terms) and [MET Norway terms](https://api.met.no/doc/TermsOfService). The cloud image is from [Unsplash](https://images.unsplash.com/photo-1501630834273-4b5604d2ee31). DM Sans is distributed under the [SIL Open Font License](web/assets/dm-sans-OFL.txt).
