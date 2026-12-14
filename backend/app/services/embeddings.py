import voyageai

VOYAGE_MODEL = "voyage-3-lite"


def _get_client(api_key: str | None = None) -> voyageai.Client:
    key = (api_key or "").strip()
    if not key:
        raise RuntimeError("Voyage AI API key is required. Add your key in Onboarding or Settings.")
    return voyageai.Client(api_key=key)


def embed_document(text: str, api_key: str | None = None) -> list[float]:
    """Generate a 512-dim Voyage AI embedding for a knowledge base document."""
    client = _get_client(api_key=api_key)
    result = client.embed([text[:8000]], model=VOYAGE_MODEL, input_type="document")
    return result.embeddings[0]


def embed_query(text: str, api_key: str | None = None) -> list[float]:
    """Generate a 512-dim Voyage AI embedding for a search query or JD."""
    client = _get_client(api_key=api_key)
    result = client.embed([text[:8000]], model=VOYAGE_MODEL, input_type="query")
    return result.embeddings[0]
