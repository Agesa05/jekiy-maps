import { HeroSection } from '@/src/components/home/HeroSection';
import { CategoryGrid } from '@/src/components/home/CategoryGrid';
import { FeaturedUmkmSection } from '@/src/components/home/FeaturedUmkmSection';
import { HowItWorksSection } from '@/src/components/home/HowItWorksSection';

export function HomePage() {
  return (
    <>
      <HeroSection />
      <CategoryGrid />
      <FeaturedUmkmSection />
      <HowItWorksSection />
    </>
  );
}
