class BaseSettings:
    pass


def Field(*, alias: str = "") -> str:
    return alias


class BillingSettings(BaseSettings):
    # eris:key
    #   type: secret
    #   owner: finance
    #   srn: srn:resource:stripe/service/stripe
    stripe_secret: str = Field(alias="STRIPE_SECRET_KEY")


def process_charge():
    """
    @pragma:queue
      queue: billing-jobs
      role: consumer
    """
    return True
