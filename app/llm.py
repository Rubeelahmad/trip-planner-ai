"""Chat-model factory.

Defaults to Groq's free tier running Llama 3.3 70B — fast, genuinely free
for moderate volume, and strong enough for tool-use/routing/extraction.
Set LLM_PROVIDER=openai (+ OPENAI_API_KEY) to swap providers without
touching any agent code, since every node only depends on the LangChain
`BaseChatModel` interface returned here.
"""
from functools import lru_cache

from langchain_core.language_models import BaseChatModel

from app.config import settings


class LLMNotConfigured(RuntimeError):
    pass


@lru_cache
def get_llm(temperature: float | None = None) -> BaseChatModel:
    temp = settings.llm_temperature if temperature is None else temperature
    provider = settings.llm_provider.lower()

    if provider == "groq" and not settings.groq_api_key and settings.openai_api_key:
        provider = "openai"
    elif provider == "openai" and not settings.openai_api_key and settings.groq_api_key:
        provider = "groq"

    if provider == "groq":
        if not settings.groq_api_key:
            raise LLMNotConfigured(
                "GROQ_API_KEY is not set. Get a free key at https://console.groq.com/keys "
                "and set it in .env (or set LLM_PROVIDER=openai + OPENAI_API_KEY)."
            )
        from langchain_groq import ChatGroq

        return ChatGroq(
            api_key=settings.groq_api_key,
            model=settings.resolved_llm_model,
            temperature=temp,
        )

    if provider == "openai":
        if not settings.openai_api_key:
            raise LLMNotConfigured(
                "OPENAI_API_KEY is not set. Set it in .env, or set "
                "LLM_PROVIDER=groq + GROQ_API_KEY for a free alternative."
            )
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(
            api_key=settings.openai_api_key,
            model=settings.resolved_llm_model,
            temperature=temp,
        )

    raise LLMNotConfigured(f"Unknown LLM_PROVIDER: {settings.llm_provider!r}")
