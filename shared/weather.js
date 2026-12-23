export const HOUR = 60 * 60 * 1000;

export const SOURCES = [
  {
    id: "open-meteo",
    name: "Open-Meteo",
    short: "Open-Meteo",
    region: "world",
    coverage: "Global · Multi-model",
  },
  {
    id: "met-norway",
    name: "MET Norway",
    short: "MET Norway",
    region: "world",
    coverage: "Global · Norwegian Meteorological Institute",
  },
  {
    id: "nws",
    name: "National Weather Service",
    short: "NWS",
    region: "north-america",
    coverage: "U.S. and territories · NOAA",
  },
  { id: "gfs", name: "NOAA GFS", short: "NOAA GFS", region: "world", coverage: "Global model via Open-Meteo", model: "gfs_seamless" },
  { id: "icon", name: "DWD ICON", short: "DWD ICON", region: "world", coverage: "German Weather Service model via Open-Meteo", model: "icon_seamless" },
  { id: "ecmwf", name: "ECMWF IFS", short: "ECMWF IFS", region: "world", coverage: "Global · European Centre model via Open-Meteo", model: "ecmwf_ifs025" },
  { id: "gem", name: "Canada GEM", short: "Canada GEM", region: "world", coverage: "Global · Environment and Climate Change Canada model via Open-Meteo", model: "gem_seamless" },
  { id: "jma", name: "Japan JMA", short: "Japan JMA", region: "world", coverage: "Global · Japan Meteorological Agency model via Open-Meteo", model: "jma_seamless" },
  { id: "meteofrance", name: "Météo-France", short: "Météo-France", region: "world", coverage: "Global · French weather service model via Open-Meteo", model: "meteofrance_seamless" },
  { id: "ukmo", name: "UK Met Office", short: "UK Met", region: "world", coverage: "Global · UK Met Office model via Open-Meteo", model: "ukmo_seamless" },
  { id: "cma", name: "China CMA GRAPES", short: "China CMA", region: "world", coverage: "Global · China Meteorological Administration model via Open-Meteo", model: "cma_grapes_global" },
  { id: "aifs", name: "ECMWF AIFS", short: "ECMWF AIFS", region: "world", coverage: "Global · European Centre AI model via Open-Meteo", model: "ecmwf_aifs025_single" },
  { id: "aicon", name: "DWD AICON", short: "DWD AICON", region: "world", coverage: "Global · German Weather Service AI model via Open-Meteo", model: "dwd_aicon_global_native" },
  { id: "aigfs", name: "NOAA AIGFS", short: "NOAA AIGFS", region: "world", coverage: "Global · NOAA AI model via Open-Meteo", model: "ncep_aigfs025" },
  { id: "hgefs", name: "NOAA HGEFS Ensemble Mean", short: "NOAA HGEFS", region: "world", coverage: "Global · NOAA hybrid ensemble average via Open-Meteo", model: "ncep_hgefs025_ensemble_mean" },
  { id: "ecmwf9", name: "ECMWF HRES 9 km", short: "ECMWF 9 km", region: "world", coverage: "Global · European Centre high-resolution model via Open-Meteo", model: "ecmwf_ifs" },
  // Station-based statistical forecasts from the German Weather Service, delivered through Bright Sky.
  { id: "mosmix", name: "DWD MOSMIX", short: "MOSMIX", region: "world", coverage: "Global · German Weather Service station forecasts via Bright Sky", provider: "brightsky" },
  // Regional models. Open-Meteo reports locations outside a model's domain, which shows as "Doesn’t cover <place>".
  { id: "hrrr", name: "NOAA HRRR", short: "NOAA HRRR", region: "north-america", coverage: "Continental U.S. · NOAA 3 km rapid-refresh model via Open-Meteo", model: "gfs_hrrr" },
  { id: "nbm", name: "NOAA National Blend", short: "NOAA Blend", region: "north-america", coverage: "Continental U.S. · NOAA National Blend of Models via Open-Meteo", model: "ncep_nbm_conus" },
  { id: "rdps", name: "Canada RDPS", short: "RDPS", region: "north-america", coverage: "North America · Canadian regional model via Open-Meteo", model: "gem_regional" },
  { id: "hrdps", name: "Canada HRDPS", short: "HRDPS", region: "north-america", coverage: "Canada and the northern U.S. · Canadian 2.5 km model via Open-Meteo", model: "gem_hrdps_continental" },
  { id: "hrdpsw", name: "Canada HRDPS West", short: "HRDPS West", region: "north-america", coverage: "Pacific Northwest · Canadian high-resolution model via Open-Meteo", model: "gem_hrdps_west" },
  { id: "icond2", name: "DWD ICON-D2", short: "ICON-D2", region: "europe", coverage: "Germany and central Europe · German 2 km model via Open-Meteo", model: "icon_d2" },
  { id: "iconeu", name: "DWD ICON-EU", short: "ICON-EU", region: "europe", coverage: "Europe · German 7 km model via Open-Meteo", model: "icon_eu" },
  { id: "arome", name: "Météo-France AROME", short: "AROME", region: "europe", coverage: "France and neighbors · French 1.3 km model via Open-Meteo", model: "meteofrance_arome_france" },
  { id: "aromehd", name: "Météo-France AROME HD", short: "AROME HD", region: "europe", coverage: "France and neighbors · French 1.3 km hourly model via Open-Meteo", model: "meteofrance_arome_france_hd" },
  { id: "arpege", name: "Météo-France ARPEGE Europe", short: "ARPEGE", region: "europe", coverage: "Europe · French 11 km model via Open-Meteo", model: "meteofrance_arpege_europe" },
  { id: "ukv", name: "UK Met Office UKV", short: "UK Met UKV", region: "europe", coverage: "United Kingdom · UK Met Office 2 km model via Open-Meteo", model: "ukmo_uk_deterministic_2km" },
  { id: "knmi", name: "KNMI HARMONIE-AROME", short: "KNMI", region: "europe", coverage: "Northwest Europe · Dutch 2 km model via Open-Meteo", model: "knmi_harmonie_arome_europe" },
  { id: "dmi", name: "DMI HARMONIE-AROME", short: "DMI", region: "europe", coverage: "Northern Europe · Danish 2 km model via Open-Meteo", model: "dmi_harmonie_arome_europe" },
  { id: "nordic", name: "MetCoOp Nordic", short: "MetCoOp", region: "europe", coverage: "Nordic countries · MET Norway, SMHI and FMI 2.5 km model via Open-Meteo", model: "metno_nordic" },
  { id: "icon-ch", name: "MeteoSwiss ICON-CH", short: "ICON-CH", region: "europe", coverage: "Switzerland and the Alps · Swiss 1 km and 2 km models via Open-Meteo", model: "meteoswiss_icon_seamless" },
  { id: "icon2i", name: "Italia Meteo ICON-2I", short: "ICON-2I", region: "europe", coverage: "Italy · Italian 2 km model via Open-Meteo", model: "italia_meteo_arpae_icon_2i" },
  { id: "msm", name: "Japan JMA MSM", short: "JMA MSM", region: "japan", coverage: "Japan · Japan Meteorological Agency 5 km model via Open-Meteo", model: "jma_msm" },
];

export const DEFAULT_LOCATION = {
  name: "San Francisco",
  region: "California",
  country: "United States",
  countryCode: "US",
  latitude: 37.7749,
  longitude: -122.4194,
  timezone: "America/Los_Angeles",
};

export const CONDITIONS = {
  clear: { label: "Clear", icon: "sun" },
  partlyCloudy: { label: "Partly cloudy", icon: "partlyCloudy" },
  cloudy: { label: "Cloudy", icon: "cloud" },
  fog: { label: "Fog", icon: "fog" },
  drizzle: { label: "Drizzle", icon: "drizzle" },
  rain: { label: "Rain", icon: "rain" },
  freezingRain: { label: "Freezing rain", icon: "freezingRain" },
  sleet: { label: "Sleet", icon: "snow" },
  hail: { label: "Hail", icon: "hail" },
  snow: { label: "Snow", icon: "snow" },
  thunder: { label: "Thunderstorms", icon: "thunder" },
};

export function validTimeZone(value) {
  if (typeof value !== "string" || value.length > 64 ||
      !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
