"""Pydantic response schemas.

Stat-heavy rows pass through as plain dicts (they're wide and the column set
may grow with the dataset); schemas are used where the API adds value:
computed URLs and list envelopes.
"""

PL_CDN = "https://resources.premierleague.com/premierleague"


# Player photos from the Premier League's current (2025+) site. The old
# premierleague/photos/players/{size}/p{code}.png path stopped getting new
# players: ~40% of this season's players 404 there vs ~1% here. Only the
# 110x140 size exists on this path; the frontend shows a silhouette on a 404.
PHOTO_CDN = "https://resources.premierleague.com/premierleague25/photos/players/110x140"


def player_photo_url(player_code: int | None) -> str | None:
    if player_code is None:
        return None
    return f"{PHOTO_CDN}/{int(player_code)}.png"


def team_badge_url(team_code: int | None, size: int = 50) -> str | None:
    if team_code is None:
        return None
    return f"{PL_CDN}/badges/{size}/t{int(team_code)}.png"
