import unittest

from app.shared.client_version import parse_client_version, validate_client_version_policy


class ClientVersionTests(unittest.TestCase):
    def test_numeric_version_ordering(self):
        self.assertLess(parse_client_version('1.9.9'), parse_client_version('1.10.0'))
        self.assertEqual(parse_client_version('0.2.0'), (0, 2, 0))
        validate_client_version_policy(None, None)
        validate_client_version_policy('1.0.0', None)
        validate_client_version_policy(None, '1.0.0')
        validate_client_version_policy('1.9.0', '1.10.0')
        with self.assertRaises(ValueError):
            validate_client_version_policy('1.10.0', '1.9.0')

    def test_invalid_versions(self):
        for value in ('', '1', '1.2', '01.2.3', '1.2.03', 'v1.2.3', '1.2.3-beta', '1.2.3+build', '1.2.3\n', ' 1.2.3', '-1.2.3', '2147483648.0.0', '１.２.３'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_client_version(value)
