"""ORM model registry and transitional compatibility imports.

Import all mapped classes before configuring relationships or Alembic metadata.
"""

from app.modules.admin.models import SecurityAuditEvent
from app.modules.auth.models import (
    AdminMfa,
    AuthSession,
    EmailChangeChallenge,
    EmailVerificationChallenge,
    PasswordResetChallenge,
    SpentRefreshToken,
)
from app.modules.friends.models import AccountAbuseReport, Friendship, FriendshipStatus, UserBlock
from app.modules.guardians.models import GuardianLink
from app.modules.location.models import LocationShare, ShareRevision
from app.modules.meetups.models import MeetupSpot
from app.modules.rides.models import FreeRide
from app.modules.skateparks.models import (
    CheckIn,
    FavoritePark,
    LogbookVisit,
    ParkCorrectionReport,
    Skatepark,
    SkateparkStatus,
)
from app.modules.users.models import Profile, User
from app.shared.db.base import Base

__all__ = [
    "AccountAbuseReport",
    "AdminMfa",
    "AuthSession",
    "Base",
    "CheckIn",
    "EmailChangeChallenge",
    "EmailVerificationChallenge",
    "FavoritePark",
    "FreeRide",
    "Friendship",
    "FriendshipStatus",
    "GuardianLink",
    "LocationShare",
    "LogbookVisit",
    "MeetupSpot",
    "ParkCorrectionReport",
    "PasswordResetChallenge",
    "Profile",
    "SecurityAuditEvent",
    "ShareRevision",
    "Skatepark",
    "SkateparkStatus",
    "SpentRefreshToken",
    "User",
    "UserBlock",
]
