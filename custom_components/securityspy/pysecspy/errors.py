"""Define package errors."""


class SecuritySpyError(Exception):
    """Define a base error."""


class InvalidCredentials(SecuritySpyError):
    """Define an error related to invalid or missing Credentials."""


class RequestError(SecuritySpyError):
    """Define an error related to invalid requests."""


class ResultError(SecuritySpyError):
    """Define an error related to the result returned from a request."""


class CaptureNotFound(RequestError):
    """Define an error for a captured file the server does not have."""
