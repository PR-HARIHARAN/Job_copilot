import voyageai
from app.config import get_settings

VOYAGE_MODEL = "voyage-3-lite"


def _get_client() -> voyageai.Client:
    settings = get_settings()
    if not settings.VOYAGE_API_KEY:
        raise RuntimeError("VOYAGE_API_KEY is not configured")
    return voyageai.Client(api_key=settings.VOYAGE_API_KEY)


def embed_document(text: str) -> list[float]:
    """Generate a 512-dim Voyage AI embedding for a knowledge base document."""
    client = _get_client()
    result = client.embed([text[:8000]], model=VOYAGE_MODEL, input_type="document")
    return result.embeddings[0]


def embed_query(text: str) -> list[float]:
    """Generate a 512-dim Voyage AI embedding for a search query or JD."""
    client = _get_client()
    result = client.embed([text[:8000]], model=VOYAGE_MODEL, input_type="query")
    return result.embeddings[0]
