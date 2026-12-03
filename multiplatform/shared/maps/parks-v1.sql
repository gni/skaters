-- Optional public skatepark dataset within a versioned raster MBTiles package.
-- The operator must populate only verified public parks within the catalog bounds.
-- Maximum 2000 rows; validate all fields before hashing and publishing the package.
CREATE TABLE skaters_parks_v1 (
    id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 2147483647),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256 AND name = trim(name) AND instr(name, char(0)) = 0),
    latitude REAL NOT NULL CHECK (latitude BETWEEN -85.0511287798066 AND 85.0511287798066),
    longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    country_code TEXT CHECK (country_code IS NULL OR (length(country_code) = 2 AND country_code GLOB '[A-Z][A-Z]')),
    status TEXT NOT NULL CHECK (status = 'verified')
);
