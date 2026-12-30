"""Projects and every project are chats too, and the other chats are inside them.

The home chat of a project is an ordinary chat in the project's folder, told apart by its id. A chat without a parent
belongs to it, and it belongs to Projects, whose own chat is in the folder that holds the projects. An id holds the
project's name because the web app keeps things by chat id for all projects together."""
from __future__ import annotations

import re

PREFIX = "home-"
PROJECTS = "Github"  # what the web app calls the folder that holds the projects, whatever its name on the disk
PROJECTS_TITLE = "Projects"


def home_id(project: str) -> str:
    return PREFIX + re.sub(r"[^A-Za-z0-9._-]+", "_", project)


def is_home(chat_id: str) -> bool:
    return chat_id.startswith(PREFIX)
