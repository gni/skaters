"""Regional grid bounds and output-budget regressions."""

import unittest
from math import ceil

from fastapi import HTTPException

from app.modules.skateparks.features.list_clusters.handler import MAX_CLUSTERS, cluster_grid_size


class RegionalClusterTests(unittest.TestCase):
    def test_grid_size_keeps_world_and_wrapped_viewports_bounded(self):
        for south, west, north, east in (
            (-90, -180, 90, 180),
            (40, -10, 55, 15),
            (-20, 170, 20, -170),
            (89, -180, 90, 180),
        ):
            width = east - west if east >= west else 360 - west + east
            for zoom in range(9):
                with self.subTest(bounds=(south, west, north, east), zoom=zoom):
                    size = cluster_grid_size(south, west, north, east, zoom)
                    self.assertGreater(size, 0)
                    self.assertLessEqual((ceil((north - south) / size) + 2) * (ceil(width / size) + 3), MAX_CLUSTERS)

    def test_invalid_bounds_and_zoom_are_rejected(self):
        for bounds in (
            (10, 0, 0, 10, 4),
            (0, 10, 10, 10, 4),
            (-91, -180, 90, 180, 4),
            (0, -181, 10, 180, 4),
            (0, -10, 10, 10, 9),
            (float('nan'), -10, 10, 10, 4),
            (0, 180, 10, -180, 4),
        ):
            with self.subTest(bounds=bounds), self.assertRaises(HTTPException) as error:
                cluster_grid_size(*bounds)
            self.assertEqual(error.exception.status_code, 422)
